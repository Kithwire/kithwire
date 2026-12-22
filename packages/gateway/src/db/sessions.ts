import { uuidArray } from "./pg-codecs";
import { ReadDatabase } from "./postgres-client";
import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import type { SessionPrincipal } from "../auth/policy";
import { Metrics } from "../observability/metrics";
import { TimestamptzColumn } from "./columns";
import { UserStatus } from "./identity-queries";
import { repositoryCall } from "./repository-call";

export class InactiveSessionUser extends Schema.TaggedError<InactiveSessionUser>()(
  "InactiveSessionUser",
  {},
) {}

const SessionRow = Schema.Struct({
  id: Schema.String,
  expires_at: TimestamptzColumn,
});
const ActiveSessionRow = Schema.Struct({
  ...SessionRow.fields,
  application_id: Schema.String,
  user_id: Schema.String,
});

// Shared with IdentityRepository, which revokes a disabled user's sessions in
// the transaction that disables it.
export const sessionQueries = (sql: PgClient.PgClient) => ({
  // Not revoked, not expired, and of an active user.
  active: SqlSchema.findAll({
    Request: Schema.Struct({
      ids: Schema.Array(Schema.String),
      now: Schema.Date,
    }),
    Result: ActiveSessionRow,
    execute: ({ ids, now }) =>
      sql`SELECT s.id, s.application_id, s.user_id, s.expires_at FROM sessions s JOIN users u ON u.application_id = s.application_id AND u.id = s.user_id WHERE s.id = ANY(${uuidArray(ids)}) AND s.revoked_at IS NULL AND s.expires_at > ${now} AND u.status = 'active'`,
  }),
  // Locked, so that issuance and disablement are serialized.
  lockUserStatus: SqlSchema.findOneOption({
    Request: Schema.Struct({ app: Schema.String, user: Schema.String }),
    Result: Schema.Struct({ status: UserStatus }),
    execute: ({ app, user }) =>
      sql`SELECT status FROM users WHERE application_id = ${app} AND id = ${user} FOR UPDATE`,
  }),
  insert: SqlSchema.findOne({
    Request: Schema.Struct({
      app: Schema.String,
      user: Schema.String,
      issuedBy: Schema.String,
      expiresAt: Schema.Date,
    }),
    Result: SessionRow,
    execute: ({ app, user, issuedBy, expiresAt }) =>
      sql`INSERT INTO sessions (application_id,user_id,issued_by,expires_at) VALUES (${app},${user},${issuedBy},${expiresAt}) RETURNING id,expires_at`,
  }),
  revoke: SqlSchema.findOneOption({
    Request: Schema.Struct({ app: Schema.String, id: Schema.String }),
    Result: Schema.Struct({ id: Schema.String }),
    execute: ({ app, id }) =>
      sql`UPDATE sessions SET revoked_at = COALESCE(revoked_at,NOW()) WHERE application_id = ${app} AND id = ${id} RETURNING id`,
  }),
  revokeUser: SqlSchema.void({
    Request: Schema.Struct({ app: Schema.String, user: Schema.String }),
    execute: ({ app, user }) =>
      sql`UPDATE sessions SET revoked_at = NOW() WHERE application_id = ${app} AND user_id = ${user} AND revoked_at IS NULL`,
  }),
});

type ActiveSessionRow = typeof ActiveSessionRow.Type;

// The principals an active session row matches exactly. Keeps the original
// principal objects: a session id alone must not authorize a different user,
// application or token expiration.
const matching = (
  principals: ReadonlyArray<SessionPrincipal>,
  rows: ReadonlyArray<ActiveSessionRow>,
  now: number,
): ReadonlySet<SessionPrincipal> => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return new Set(
    principals.filter((principal) => {
      const row = byId.get(principal.sessionId);
      return (
        principal.expiresAt > now &&
        row?.application_id === principal.applicationId &&
        row.user_id === principal.userId &&
        row.expires_at.getTime() === principal.expiresAt
      );
    }),
  );
};

export class SessionRepository extends Context.Service<
  SessionRepository,
  {
    // `issuedBy` names the Admin API actor, as audit rows do.
    issue(
      app: string,
      user: string,
      issuedBy: string,
      expiresAt: number,
    ): Effect.Effect<SessionPrincipal, InactiveSessionUser>;
    active(principal: SessionPrincipal, now: number): Effect.Effect<boolean>;
    // The principals whose session is active and matches them exactly.
    activePrincipals(
      principals: ReadonlyArray<SessionPrincipal>,
      now: number,
    ): Effect.Effect<ReadonlySet<SessionPrincipal>>;
    revoke(app: string, id: string): Effect.Effect<boolean>;
    revokeUser(app: string, user: string): Effect.Effect<void>;
  }
>()("@kithwire/gateway/db/SessionRepository") {
  static readonly layer = Layer.effect(
    SessionRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const call = repositoryCall(yield* Metrics);
      const queries = sessionQueries(sql);
      const reads = sessionQueries(yield* ReadDatabase);

      const issue = Effect.fn("SessionRepository.issue")(
        (app: string, user: string, issuedBy: string, expiresAt: number) =>
          sql.withTransaction(
            Effect.gen(function* () {
              const locked = yield* queries.lockUserStatus({ app, user });
              if (Option.isNone(locked) || locked.value.status !== "active")
                return yield* new InactiveSessionUser({});
              const session = yield* queries.insert({
                app,
                user,
                issuedBy,
                expiresAt: new Date(expiresAt),
              });
              return {
                applicationId: app,
                userId: user,
                sessionId: session.id,
                expiresAt: session.expires_at.getTime(),
              };
            }),
          ),
        call,
      );

      const activePrincipals = Effect.fn("SessionRepository.activePrincipals")(
        function* (principals: ReadonlyArray<SessionPrincipal>, now: number) {
          if (principals.length === 0) return new Set<SessionPrincipal>();
          const rows = yield* reads.active({
            ids: [...new Set(principals.map((p) => p.sessionId))],
            now: new Date(now),
          });
          return matching(principals, rows, now);
        },
        call,
      );

      return SessionRepository.of({
        issue,
        active: (principal, now) =>
          Effect.map(activePrincipals([principal], now), (active) =>
            active.has(principal),
          ),
        activePrincipals,
        revoke: Effect.fn("SessionRepository.revoke")(
          (app: string, id: string) =>
            Effect.map(queries.revoke({ app, id }), Option.isSome),
          call,
        ),
        revokeUser: Effect.fn("SessionRepository.revokeUser")(
          (app: string, user: string) => queries.revokeUser({ app, user }),
          call,
        ),
      });
    }),
  );
}
