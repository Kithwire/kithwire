import { ReadDatabase } from "./postgres-client";
import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option } from "effect";
import { capabilitiesByRole, type Policy } from "../auth/policy";
import { Metrics } from "../observability/metrics";
import {
  type ApplicationRow,
  applicationQueries,
  type ReadableMembersRow,
  type UserRow,
  type UserStatus,
  type UserUpdates,
  userQueries,
} from "./identity-queries";
import { repositoryCall } from "./repository-call";
import { sessionQueries } from "./sessions";

export {
  ApplicationRow,
  RATE_LIMIT_MULTIPLIER_MAX,
  RateLimitMultiplier,
  UserRow,
  UserStatus,
  UserUpdates,
} from "./identity-queries";

// The members of a ReadableMembersRow whose role may read the channel.
const readers = ({
  members,
  policy,
  channel_status,
}: ReadableMembersRow): ReadonlySet<string> => {
  const byRole = capabilitiesByRole(policy, channel_status);
  return new Set(
    members
      .filter((member) =>
        (member.is_admin ? byRole.admin : byRole.member).includes(
          "channel.read",
        ),
      )
      .map((member) => member.id),
  );
};

const makeReadableMembers = Effect.gen(function* () {
  const users = userQueries(yield* ReadDatabase);
  const call = repositoryCall(yield* Metrics);
  return Effect.fn("IdentityRepository.readableMemberUserIds")(function* (
    app: string,
    channelId: string,
  ) {
    const row = yield* users.readableMembers({ app, channelId });
    return Option.isNone(row) ? new Set<string>() : readers(row.value);
  }, call);
});

const makeRateLimitMultiplier = Effect.gen(function* () {
  const users = userQueries(yield* ReadDatabase);
  const call = repositoryCall(yield* Metrics);
  return Effect.fn("IdentityRepository.rateLimitMultiplier")(
    (app: string, id: string) =>
      Effect.map(
        users.rateLimitMultiplier({ app, id }),
        Option.map((row) => row.rate_limit_multiplier),
      ),
    call,
  );
});

// A written User, and the multiplier the write replaced: read only when the
// write sets one, and null too when the write created the User.
export interface UserWrite {
  readonly user: UserRow;
  readonly previousMultiplier: number | null;
}

// Writes a User; one that sets its multiplier first locks the row in the
// same transaction, so the previous value is the one it replaced.
const makeUserWrites = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const users = userQueries(sql);
  const call = repositoryCall(yield* Metrics);
  const withPrevious = <A, E>(
    key: { app: string; id: string },
    updates: UserUpdates,
    write: Effect.Effect<A, E>,
  ) =>
    updates.rate_limit_multiplier === undefined
      ? Effect.map(write, (result) => ({ result, previous: null }))
      : sql.withTransaction(
          Effect.gen(function* () {
            const locked = yield* users.lockRateLimitMultiplier(key);
            const result = yield* write;
            const previous = Option.match(locked, {
              onNone: () => null,
              onSome: (row) => row.rate_limit_multiplier,
            });
            return { result, previous };
          }),
        );
  return {
    upsertUser: Effect.fn("IdentityRepository.upsertUser")(
      (app: string, id: string, updates: UserUpdates) =>
        withPrevious(
          { app, id },
          updates,
          users.upsert({ app, id, updates }),
        ).pipe(
          Effect.map(
            ({ result, previous }): UserWrite => ({
              user: result,
              previousMultiplier: previous,
            }),
          ),
        ),
      call,
    ),
    updateUser: Effect.fn("IdentityRepository.updateUser")(
      (app: string, id: string, updates: UserUpdates) =>
        withPrevious(
          { app, id },
          updates,
          users.update({ app, id, updates }),
        ).pipe(
          Effect.map(({ result, previous }) =>
            Option.map(
              result,
              (user): UserWrite => ({ user, previousMultiplier: previous }),
            ),
          ),
        ),
      call,
    ),
  };
});

// Applications and their users.
export class IdentityRepository extends Context.Service<
  IdentityRepository,
  {
    application(id: string): Effect.Effect<Option.Option<ApplicationRow>>;
    policy(
      id: string,
      policy: Policy,
    ): Effect.Effect<Option.Option<ApplicationRow>>;
    user(app: string, id: string): Effect.Effect<Option.Option<UserRow>>;
    // A User's rate limit multiplier, read on the read pool.
    rateLimitMultiplier(
      app: string,
      id: string,
    ): Effect.Effect<Option.Option<number>>;
    // The Channel's active members who may read it now: membership, user
    // status, admin flag and read policy from one query.
    readableMemberUserIds(
      app: string,
      channelId: string,
    ): Effect.Effect<ReadonlySet<string>>;
    // Creates or updates a user whose id is within the new-user contract.
    upsertUser(
      app: string,
      id: string,
      updates: UserUpdates,
    ): Effect.Effect<UserWrite>;
    // Updates an existing user, including a grandfathered id.
    updateUser(
      app: string,
      id: string,
      updates: UserUpdates,
    ): Effect.Effect<Option.Option<UserWrite>>;
    // Disabling a user also revokes its sessions.
    userStatus(
      app: string,
      id: string,
      status: UserStatus,
    ): Effect.Effect<Option.Option<UserRow>>;
  }
>()("@kithwire/gateway/db/IdentityRepository") {
  static readonly layer = Layer.effect(
    IdentityRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const call = repositoryCall(yield* Metrics);
      const applications = applicationQueries(sql);
      const users = userQueries(sql);
      const sessions = sessionQueries(sql);
      const read = yield* ReadDatabase;
      const userReads = userQueries(read);
      const applicationReads = applicationQueries(read);

      return IdentityRepository.of({
        application: Effect.fn("IdentityRepository.application")(
          applicationReads.find,
          call,
        ),
        policy: Effect.fn("IdentityRepository.policy")(
          (app: string, policy: Policy) =>
            applications.setPolicy({ app, policy }),
          call,
        ),
        user: Effect.fn("IdentityRepository.user")(
          (app: string, id: string) => userReads.find({ app, id }),
          call,
        ),
        rateLimitMultiplier: yield* makeRateLimitMultiplier,
        readableMemberUserIds: yield* makeReadableMembers,
        ...(yield* makeUserWrites),
        userStatus: Effect.fn("IdentityRepository.userStatus")(
          (app: string, id: string, status: UserStatus) =>
            sql.withTransaction(
              Effect.gen(function* () {
                const user = yield* users.setStatus({ app, id, status });
                if (status === "disabled")
                  yield* sessions.revokeUser({ app, user: id });
                return user;
              }),
            ),
          call,
        ),
      });
    }),
  );
}
