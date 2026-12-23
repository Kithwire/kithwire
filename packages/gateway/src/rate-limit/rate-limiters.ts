import { Clock, Context, Effect, Layer } from "effect";
import { identityKey } from "../auth/policy";
import { type Config, GatewayConfig } from "../config";
import { Metrics } from "../observability/metrics";
import { GcraLimiter } from "./limiter";
import { type RateLimitedUser, UserRateLimits } from "./user-rate-limits";

export type { RateLimitedUser } from "./user-rate-limits";

// The refill periods of the configured limits (config.ts RATE_LIMIT_*): each
// bucket holds its limit and refills it once per period. Native SDKs pace
// themselves by the defaults over a sliding window
// (scripts/native/conformance.ts), which never asks more than GCRA admits.
export const MESSAGE_RATE_WINDOW_MS = 60_000;
export const STREAM_RATE_WINDOW_MS = 1_000;
// Registering and unregistering push devices, per User per minute. An app
// does it once a sign-in, so nothing needs more and it is not configurable.
export const PUSH_DEVICE_CHANGES_PER_MIN = 30;

// Each check takes from its GCRA buckets (limiter.ts) and is true while the
// caller is within them; a refused check takes nothing from the bucket that
// refused it. Every per-User bucket holds the configured limit times the
// User's rate limit multiplier (UserRateLimits, migration 019); the
// per-Channel bucket is the configured limit for every sender.
export class RateLimiters extends Context.Service<
  RateLimiters,
  {
    // A message, over any transport: the sender's bucket, then the channel's.
    message(user: RateLimitedUser, channelId: string): Effect.Effect<boolean>;
    // Card Actions spend from the sender's message bucket.
    cardAction(user: RateLimitedUser): Effect.Effect<boolean>;
    streamFrame(user: RateLimitedUser): Effect.Effect<boolean>;
    // A sync costs one unit per channel it names, and at least one.
    sync(user: RateLimitedUser, channels: number): Effect.Effect<boolean>;
    // A REST message search.
    search(user: RateLimitedUser): Effect.Effect<boolean>;
    // A presigned upload (POST /channels/:id/uploads).
    upload(user: RateLimitedUser): Effect.Effect<boolean>;
    // Registering or unregistering a push device.
    pushDevice(user: RateLimitedUser): Effect.Effect<boolean>;
  }
>()("@kithwire/gateway/rate-limit/RateLimiters") {
  // One set of buckets per layer build, so every gateway instance has its own.
  static readonly layer = Layer.effect(
    RateLimiters,
    Effect.gen(function* () {
      const config = yield* GatewayConfig;
      const metrics = yield* Metrics;
      const multipliers = yield* UserRateLimits;
      const buckets = userBuckets(config);
      const channelMessages = new GcraLimiter(
        config.rateLimitMessagesPerChannelPerMin,
        MESSAGE_RATE_WINDOW_MS,
      );
      const takeMessage = take(buckets.messages);

      // `allowed` takes from the User's buckets: its key, and the multiplier
      // read before the time, so a slow cold read never spends a later refill.
      const spend = (
        user: RateLimitedUser,
        allowed: (key: string, now: number, multiplier: number) => boolean,
      ) =>
        Effect.gen(function* () {
          const multiplier = yield* multipliers.multiplier(user);
          const now = yield* Clock.currentTimeMillis;
          const key = identityKey(user.applicationId, user.userId);
          const within = allowed(key, now, multiplier);
          if (!within) metrics.rateLimitRejections.inc();
          return within;
        });
      return RateLimiters.of({
        message: (user, channelId) =>
          spend(
            user,
            (key, now, multiplier) =>
              takeMessage(key, now, multiplier) &&
              channelMessages.allow(channelId, now),
          ),
        cardAction: (user) => spend(user, takeMessage),
        streamFrame: (user) => spend(user, take(buckets.streamFrames)),
        sync: (user, channels) =>
          spend(user, take(buckets.syncs, Math.max(1, channels))),
        search: (user) => spend(user, take(buckets.searches)),
        upload: (user) => spend(user, take(buckets.uploads)),
        pushDevice: (user) => spend(user, take(buckets.pushDevices)),
      });
    }),
  );
}

// One unit (or `cost`) from one per-User bucket.
const take =
  (bucket: GcraLimiter, cost = 1) =>
  (key: string, now: number, multiplier: number) =>
    bucket.allow(key, now, cost, multiplier);

// The per-User buckets, at their configured limits.
const userBuckets = (config: Config) => ({
  messages: new GcraLimiter(
    config.rateLimitMessagesPerUserPerMin,
    MESSAGE_RATE_WINDOW_MS,
  ),
  streamFrames: new GcraLimiter(
    config.rateLimitStreamFramesPerUserPerSec,
    STREAM_RATE_WINDOW_MS,
  ),
  syncs: new GcraLimiter(
    config.rateLimitSyncChannelsPerUserPerMin,
    MESSAGE_RATE_WINDOW_MS,
  ),
  searches: new GcraLimiter(
    config.rateLimitSearchesPerUserPerMin,
    MESSAGE_RATE_WINDOW_MS,
  ),
  uploads: new GcraLimiter(
    config.rateLimitUploadsPerUserPerMin,
    MESSAGE_RATE_WINDOW_MS,
  ),
  pushDevices: new GcraLimiter(
    PUSH_DEVICE_CHANGES_PER_MIN,
    MESSAGE_RATE_WINDOW_MS,
  ),
});
