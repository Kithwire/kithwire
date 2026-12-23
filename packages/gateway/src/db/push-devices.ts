import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import type { SessionPrincipal } from "../auth/policy";
import { Metrics } from "../observability/metrics";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

export const PUSH_PLATFORMS = ["android", "ios", "web"] as const;
export const PushPlatform = Schema.Literals(PUSH_PLATFORMS);
export type PushPlatform = typeof PushPlatform.Type;

// A User's newest devices are kept; each one multiplies every push.
export const PUSH_DEVICES_MAX = 20;
// sql/023 holds a token to this many bytes; Firebase's are under 300.
export const PUSH_TOKEN_MAX = 2048;

export const PushDeviceRow = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
  platform: PushPlatform,
});
export type PushDeviceRow = typeof PushDeviceRow.Type;

export interface DeviceRegistration {
  readonly token: string;
  readonly platform: PushPlatform;
}

const Owner = Schema.Struct({ app: Schema.String, user: Schema.String });
const Token = Schema.Struct({ ...Owner.fields, token: Schema.String });

const deviceQueries = (sql: PgClient.PgClient) => ({
  // Another User's registration of the same app goes, and takes the pushes
  // still owed to that User with it.
  release: SqlSchema.void({
    Request: Token,
    execute: ({ app, user, token }) =>
      sql`DELETE FROM push_devices WHERE application_id = ${app} AND token = ${token} AND user_id <> ${user}`,
  }),
  upsert: SqlSchema.void({
    Request: Schema.Struct({
      ...Token.fields,
      session: Schema.String,
      platform: PushPlatform,
    }),
    execute: ({ app, user, session, token, platform }) =>
      sql`INSERT INTO push_devices (application_id, user_id, session_id, token, platform)
        VALUES (${app}, ${user}, ${session}::uuid, ${token}, ${platform})
        ON CONFLICT (application_id, token) DO UPDATE SET
          user_id = EXCLUDED.user_id, session_id = EXCLUDED.session_id,
          platform = EXCLUDED.platform, registered_at = NOW()`,
  }),
  // The oldest registrations beyond the User's limit.
  trim: SqlSchema.void({
    Request: Owner,
    execute: ({ app, user }) =>
      sql`DELETE FROM push_devices WHERE id IN (
          SELECT id FROM push_devices WHERE application_id = ${app} AND user_id = ${user}
          ORDER BY registered_at DESC, id OFFSET ${PUSH_DEVICES_MAX})`,
  }),
  remove: SqlSchema.void({
    Request: Token,
    execute: ({ app, user, token }) =>
      sql`DELETE FROM push_devices WHERE application_id = ${app} AND user_id = ${user} AND token = ${token}`,
  }),
  // Only the token that was refused: the device may have registered another.
  forget: SqlSchema.void({
    Request: Schema.Struct({ id: Schema.String, token: Schema.String }),
    execute: ({ id, token }) =>
      sql`DELETE FROM push_devices WHERE id = ${id}::uuid AND token = ${token}`,
  }),
  // The ones a push would go to now.
  reachable: SqlSchema.findAll({
    Request: Owner,
    Result: PushDeviceRow,
    execute: ({ app, user }) =>
      sql`SELECT d.id, d.token, d.platform FROM push_devices d
        JOIN sessions s ON s.id = d.session_id AND s.revoked_at IS NULL
        WHERE d.application_id = ${app} AND d.user_id = ${user}
        ORDER BY d.registered_at DESC, d.id`,
  }),
  count: SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ count: Schema.Int }),
    execute: (app) =>
      sql`SELECT count(*)::int AS count FROM push_devices WHERE application_id = ${app}`,
  }),
});

// The devices Users are reached on.
export class PushDeviceRepository extends Context.Service<
  PushDeviceRepository,
  {
    // The token is the caller's from now on, whoever registered it before.
    register(
      principal: SessionPrincipal,
      device: DeviceRegistration,
    ): Effect.Effect<void>;
    // The caller's own registration only.
    remove(principal: SessionPrincipal, token: string): Effect.Effect<void>;
    forget(id: string, token: string): Effect.Effect<void>;
    reachable(
      app: string,
      user: string,
    ): Effect.Effect<ReadonlyArray<PushDeviceRow>>;
    count(app: string): Effect.Effect<number>;
  }
>()("@kithwire/gateway/db/PushDeviceRepository") {
  static readonly layer = Layer.effect(
    PushDeviceRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const writes = deviceQueries(sql);
      const reads = deviceQueries(yield* ReadDatabase);
      const call = repositoryCall(yield* Metrics);
      return PushDeviceRepository.of({
        register: Effect.fn("PushDeviceRepository.register")(
          (
            { applicationId: app, userId: user, sessionId }: SessionPrincipal,
            { token, platform }: DeviceRegistration,
          ) =>
            sql.withTransaction(
              Effect.gen(function* () {
                yield* writes.release({ app, user, token });
                yield* writes.upsert({
                  app,
                  user,
                  token,
                  platform,
                  session: sessionId,
                });
                yield* writes.trim({ app, user });
              }),
            ),
          call,
        ),
        remove: Effect.fn("PushDeviceRepository.remove")(
          ({ applicationId, userId }: SessionPrincipal, token: string) =>
            writes.remove({ app: applicationId, user: userId, token }),
          call,
        ),
        forget: Effect.fn("PushDeviceRepository.forget")(
          (id: string, token: string) => writes.forget({ id, token }),
          call,
        ),
        reachable: Effect.fn("PushDeviceRepository.reachable")(
          (app: string, user: string) => reads.reachable({ app, user }),
          call,
        ),
        count: Effect.fn("PushDeviceRepository.count")(
          (app: string) => Effect.map(reads.count(app), ({ count }) => count),
          call,
        ),
      });
    }),
  );
}
