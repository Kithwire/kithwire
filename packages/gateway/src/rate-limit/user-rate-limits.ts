import { Context, Effect, Layer, Option, Schema, Stream } from "effect";
import { GenerationCache } from "../auth/generation-cache";
import { identityKey } from "../auth/policy";
import { IdentityRepository } from "../db/identities";
import { PgListener } from "../db/pg-listener";
import { USERS_TOPIC } from "../fanout/notify-topics";
import { logFailureCause } from "../observability/failure-cause";
import { SESSION_SWEEP_INTERVAL } from "../ws/session-revocation";

// The Users this gateway remembers a multiplier for. An entry is a number; the
// least recently used is dropped past the bound and read again when needed.
export const USER_RATE_LIMIT_CACHE_CAPACITY = 100_000;

// The User a rate limit counts: its application and id.
export interface RateLimitedUser {
  readonly applicationId: string;
  readonly userId: string;
}

// Each User's rate limit multiplier (migration 019): what its per-User
// buckets are multiplied by. Cached per User, so a warm check reads nothing;
// a change to `users.rate_limit_multiplier` notifies `kithwire_users`, which
// drops the User's entry (userRateLimitRefreshLayer), and a listener
// reconnect or a missed notification drops them all. A read that a change
// overtook is used once and not kept.
//
// Like the authorization snapshots, entries are also dropped every session
// sweep (60 s): a lane that is down, or stalled before its probe finds it
// lost, delivers no notification, so a change made meanwhile holds within
// one sweep rather than for the whole outage.
export class UserRateLimits extends Context.Service<
  UserRateLimits,
  {
    multiplier(user: RateLimitedUser): Effect.Effect<number>;
    // The User's multiplier changed: the next check reads it again.
    invalidate(user: RateLimitedUser): void;
    // Changes may have been missed: every User's multiplier is read again.
    flush(): void;
  }
>()("@kithwire/gateway/rate-limit/UserRateLimits") {
  static readonly layer = Layer.effect(
    UserRateLimits,
    Effect.gen(function* () {
      const identities = yield* IdentityRepository;
      const cache = new GenerationCache<number | undefined>(
        USER_RATE_LIMIT_CACHE_CAPACITY,
        (value) => value !== undefined,
      );
      // An unknown User keeps the configured limits; it is not cached.
      const read = ({ applicationId, userId }: RateLimitedUser) =>
        Effect.map(
          identities.rateLimitMultiplier(applicationId, userId),
          Option.getOrUndefined,
        );
      return UserRateLimits.of({
        multiplier: (user) =>
          cache
            .get(identityKey(user.applicationId, user.userId), read(user))
            .pipe(
              Effect.catchTag("AuthorizationChanged", () => read(user)),
              Effect.map((multiplier) => multiplier ?? 1),
            ),
        invalidate: (user) =>
          cache.invalidate(identityKey(user.applicationId, user.userId)),
        flush: () => cache.clear(),
      });
    }),
  );

  // Every User keeps this multiplier; for tests of the buckets alone.
  static readonly fixed = (multipliers: (user: RateLimitedUser) => number) =>
    Layer.succeed(
      UserRateLimits,
      UserRateLimits.of({
        multiplier: (user) => Effect.succeed(multipliers(user)),
        invalidate: () => {},
        flush: () => {},
      }),
    );
}

const UserChange = Schema.Struct({
  app: Schema.String,
  user_id: Schema.String,
});
const decodeUserChange = Schema.decodeUnknownEffect(
  Schema.fromJsonString(UserChange),
);

// Keeps UserRateLimits current from `kithwire_users` (migration 019), and
// bounds what a lost notification can leave stale to one session sweep.
export const userRateLimitRefreshLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const limits = yield* UserRateLimits;
    const listener = yield* PgListener;
    const feed = yield* listener.openFeed((topic) => topic === USERS_TOPIC);
    yield* feed.notifications.pipe(
      Stream.runForEach(({ payload }) =>
        decodeUserChange(payload).pipe(
          Effect.map((change) =>
            limits.invalidate({
              applicationId: change.app,
              userId: change.user_id,
            }),
          ),
          Effect.catchCause((cause) =>
            logFailureCause("User rate limit notification failed", cause),
          ),
        ),
      ),
      Effect.forkScoped,
    );
    yield* Stream.merge(feed.reconnects, feed.missed).pipe(
      Stream.runForEach(() => Effect.sync(() => limits.flush())),
      Effect.forkScoped,
    );
    yield* Effect.sync(() => limits.flush()).pipe(
      Effect.delay(SESSION_SWEEP_INTERVAL),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
