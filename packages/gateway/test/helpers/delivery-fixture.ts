import { OutboxWake } from "../../src/fanout/outbox-wake";
import { AuthorizationSnapshots } from "../../src/auth/authorization-snapshots";
import { revocationIngress } from "../../src/ws/revocation-ingress";
import type { Revocation } from "../../src/auth/revocation";
import { RevokedSessions } from "../../src/auth/revoked-sessions";
import { randomUUID } from "node:crypto";
import { PgClient } from "@effect/sql-pg";
import type { ServerFrame } from "@kithwire/chat-core";
import { Effect, Layer } from "effect";
import { Statement } from "effect/sql";
import { Access } from "../../src/auth/access";
import type { SessionPrincipal } from "../../src/auth/policy";
import { CONFIG_DEFAULTS, GatewayConfig } from "../../src/config";
import { ChannelRepository } from "../../src/db/channels";
import { IdentityRepository } from "../../src/db/identities";
import { MessageRepository } from "../../src/db/messages";
import { ParticipantRepository } from "../../src/db/participants";
import { postgresClientLayer } from "../../src/db/postgres-client";
import { SessionRepository } from "../../src/db/sessions";
import { Metrics } from "../../src/observability/metrics";
import { AdminChannelRepository } from "../../src/db/admin-channels";
import type { Connection, EncodedFrame } from "../../src/ws/connection";
import { Connections } from "../../src/ws/connections";
import { type TestConfigOverrides, testConfig } from "./gateway";
import { makeIdleBarrier } from "./idle";
import {
  makeStatementProbe,
  type StatementHook,
  unprobed,
} from "./statement-probe";

// The repository methods whose statement counts the delivery suites bound.
export const SESSION_READ = "SessionRepository.activePrincipals";
export const CHANNEL_READ = "ChannelRepository.deliveryResources";
export const READER_READ = "IdentityRepository.readableMemberUserIds";
export const APPLICATION_READ = "IdentityRepository.application";

// Sessions expire an hour after the epoch, where TestClock starts; live tests
// move a principal's expiresAt before the layer seeds it.
const TEST_CLOCK_EXPIRY = 3_600_000;

export interface DeliveryFixtureOptions {
  readonly applicationId?: string;
  readonly snapshots?: "on" | "off";
  readonly notifications?: boolean;
  readonly snapshotMembers?: number;
  // Other settings of the fixture's gateway configuration.
  readonly config?: TestConfigOverrides;
}

// An application of its own in real Postgres: `userCount` users user-0..n
// with one session each, `channelCount` channels they all belong to (even
// users are admins), and the gateway services that authorize delivery over
// it. The rows are inserted when a layer is built, from the principals and
// channel ids as they are then.
export const deliveryFixture = (
  userCount: number,
  channelCount = 1,
  {
    snapshots = "off",
    notifications = false,
    snapshotMembers = CONFIG_DEFAULTS.authorizationSnapshotMembers,
    applicationId = `delivery-${randomUUID().slice(0, 8)}`,
    config = {},
  }: DeliveryFixtureOptions = {},
) => {
  const app = { id: applicationId };
  const principals: SessionPrincipal[] = Array.from(
    { length: userCount },
    (_, i) => ({
      applicationId: app.id,
      userId: `user-${i}`,
      sessionId: randomUUID(),
      expiresAt: TEST_CLOCK_EXPIRY,
    }),
  );
  const channels = Array.from({ length: channelCount }, () => ({
    id: randomUUID(),
  }));
  const probe = makeStatementProbe();
  const barrier = makeIdleBarrier(probe.inFlight);

  // The client the seed layer was built with: persisted changes use it too,
  // so a statement hook can make one.
  let client: PgClient.PgClient | undefined;
  const write = <A>(
    run: (sql: PgClient.PgClient) => Effect.Effect<A, unknown>,
  ): Effect.Effect<A> =>
    Effect.suspend(() =>
      client === undefined
        ? Effect.die(new Error("The delivery fixture's layer is not built"))
        : unprobed(run(client)).pipe(Effect.orDie),
    );

  // Triggers are skipped (nobody listens to their notifications here, and
  // foreign keys hold by construction); this needs a superuser, as the test
  // databases are.
  const withoutTriggers = <A>(
    sql: PgClient.PgClient,
    statements: Effect.Effect<A, unknown>,
  ) =>
    sql.withTransaction(
      Effect.andThen(
        sql`SET LOCAL session_replication_role = replica`,
        statements,
      ),
    );

  const insertRows = (sql: PgClient.PgClient) =>
    withoutTriggers(
      sql,
      Effect.gen(function* () {
        const channelIds = channels.map((c) => c.id);
        yield* sql`INSERT INTO applications (id, name, policy) VALUES (${app.id}, ${app.id}, ${sql.json({ preset: "collaborative" })})`;
        yield* sql`INSERT INTO users (application_id, id) SELECT ${app.id}, 'user-' || n FROM generate_series(0, ${userCount - 1}) AS n`;
        yield* sql`INSERT INTO sessions (id, application_id, user_id, issued_by, expires_at)
          SELECT s.id::uuid, ${app.id}, s.user_id, 'test', s.expires_at
          FROM unnest(${principals.map((p) => p.sessionId)}::text[], ${principals.map((p) => p.userId)}::text[], ${principals.map((p) => new Date(p.expiresAt).toISOString())}::timestamptz[]) AS s(id, user_id, expires_at)`;
        yield* sql`INSERT INTO channels (id, application_id, type) SELECT id::uuid, ${app.id}, 'chat' FROM unnest(${channelIds}::text[]) AS id`;
        yield* sql`INSERT INTO channel_participants (application_id, channel_id, user_id, role, is_admin)
          SELECT ${app.id}, c::uuid, 'user-' || n, 'member', n % 2 = 0
          FROM unnest(${channelIds}::text[]) AS c, generate_series(0, ${userCount - 1}) AS n`;
      }),
    );

  const deleteRows = (sql: PgClient.PgClient) =>
    withoutTriggers(
      sql,
      Effect.gen(function* () {
        yield* sql`DELETE FROM webhook_events WHERE application_id = ${app.id}`;
        yield* sql`DELETE FROM webhook_deliveries WHERE application_id = ${app.id}`;
        yield* sql`DELETE FROM webhook_endpoints WHERE application_id = ${app.id}`;
        yield* sql`DELETE FROM message_outbox WHERE channel_id = ANY(${channels.map((c) => c.id)}::uuid[])`;
        yield* sql`DELETE FROM channel_dispatch_watermarks WHERE channel_id = ANY(${channels.map((c) => c.id)}::uuid[])`;
        yield* sql`DELETE FROM read_receipts WHERE channel_id = ANY(${channels.map((c) => c.id)}::uuid[])`;
        yield* sql`DELETE FROM messages WHERE channel_id = ANY(${channels.map((c) => c.id)}::uuid[])`;
        for (const table of [
          "channel_participants",
          "channels",
          "sessions",
          "users",
        ])
          yield* sql`DELETE FROM ${sql(table)} WHERE application_id = ${app.id}`;
        yield* sql`DELETE FROM applications WHERE id = ${app.id}`;
      }),
    );

  // Inserts the fixture's rows, and deletes them when the layer is released.
  const seed = Layer.effectDiscard(
    Effect.gen(function* () {
      client = yield* PgClient.PgClient;
      yield* Effect.acquireRelease(write(insertRows), () => write(deleteRows));
      // Freshly inserted rows have no statistics yet; without them Postgres
      // plans the delivery read as if the tables were empty.
      yield* write(
        (sql) => sql`ANALYZE users, sessions, channels, channel_participants`,
      );
    }),
  );

  const database = Layer.mergeAll(
    AdminChannelRepository.layer,
    ChannelRepository.layer,
    IdentityRepository.layer,
    SessionRepository.layer,
    MessageRepository.layer,
    ParticipantRepository.layer,
  ).pipe(
    Layer.provideMerge(seed),
    Layer.provideMerge(
      Layer.mergeAll(postgresClientLayer, Metrics.layer, OutboxWake.layer),
    ),
    Layer.provideMerge(
      Layer.merge(
        Layer.succeed(Statement.CurrentTransformer, probe.transformer),
        barrier.layer,
      ),
    ),
    Layer.provideMerge(
      GatewayConfig.layer(
        testConfig({
          authorizationSnapshots: snapshots,
          authorizationSnapshotMembers: snapshotMembers,
          ...config,
        }),
      ),
    ),
    Layer.orDie,
  );
  const authorization = Access.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(AuthorizationSnapshots.layer, RevokedSessions.layer).pipe(
        Layer.provideMerge(database),
      ),
    ),
  );
  let ingress:
    | ((revocation: Revocation) => Effect.Effect<ReadonlyArray<Connection>>)
    | undefined;
  type NotificationTarget = Pick<
    Connections["Service"],
    "affected" | "invalidateAuthorization"
  >;
  let connections: NotificationTarget | undefined;
  const attachNotifications = Effect.fnUntraced(function* (
    target: NotificationTarget,
  ) {
    ingress = revocationIngress(
      yield* AuthorizationSnapshots,
      yield* RevokedSessions,
      target.affected,
    );
    connections = target;
  });
  const layer = Layer.effectDiscard(
    Effect.gen(function* () {
      yield* attachNotifications(yield* Connections);
    }),
  ).pipe(
    Layer.provideMerge(
      Connections.layer.pipe(Layer.provideMerge(authorization)),
    ),
  );

  const makeConnection = (index: number) => {
    const frames: ServerFrame[] = [];
    // What arrived through sendEncoded, as handed over: a broadcast shares one.
    const encodings: EncodedFrame[] = [];
    const closes: number[] = [];
    const closeReasons: string[] = [];
    const principal = principals[index]!;
    const connection: Connection = {
      id: `connection-${index}`,
      userId: principal.userId,
      principal,
      send: (frame) =>
        Effect.sync(() => {
          frames.push(frame);
        }),
      // Through `send`, so a test that replaces `send` also sees broadcasts.
      sendEncoded: (encoded) =>
        Effect.suspend(() => {
          encodings.push(encoded);
          return connection.send(encoded.frame);
        }),
      close: (code, reason) =>
        Effect.sync(() => {
          closes.push(code);
          closeReasons.push(reason);
        }),
    };
    return { connection, frames, encodings, closes, closeReasons };
  };

  const channelId = (index: number) => channels[index]!.id;
  const userId = (index: number) => principals[index]!.userId;

  // Service tests can deliver the trigger's invalidation synchronously; tests
  // for lost notifications leave this off and drive the listener themselves.
  const notified = <A>(
    effect: Effect.Effect<A>,
    channel?: string,
    sid?: string,
    user?: string,
  ) =>
    effect.pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (!notifications) return Effect.void;
          if (!ingress || !connections)
            return Effect.die(new Error("Authorization fixture not built"));
          if (sid) return ingress({ sid }).pipe(Effect.asVoid);
          if (user)
            return ingress({ app: app.id, user_id: user }).pipe(Effect.asVoid);
          return connections
            .invalidateAuthorization(app.id, channel)
            .pipe(Effect.asVoid);
        }),
      ),
    );

  return {
    app,
    snapshots,
    attachNotifications,
    principals,
    channels,
    authorization,
    layer,
    // Inserts the rows; for a second fixture sharing another's client.
    seed,
    makeConnection,
    get statements() {
      return probe.statements;
    },
    clearStatements: () => probe.clear(),
    statementTransformer: probe.transformer,
    compiledFor: probe.compiledFor,
    before: (method: string, hook: StatementHook | undefined) =>
      probe.before(
        snapshots === "on" && method === CHANNEL_READ
          ? "ChannelRepository.authorization"
          : method,
        hook,
      ),
    // Drains runnable work and all tracked SQL continuations at this time.
    idle: barrier.idle,

    // --- Persisted changes ---
    setPolicy: (policy: unknown) =>
      notified(
        write(
          (sql) =>
            sql`UPDATE applications SET policy = ${sql.json(policy)} WHERE id = ${app.id}`,
        ),
        undefined,
        undefined,
      ),
    revokeSession: (index: number) =>
      notified(
        write(
          (sql) =>
            sql`UPDATE sessions SET revoked_at = NOW() WHERE id = ${principals[index]!.sessionId}`,
        ),
        undefined,
        principals[index]!.sessionId,
      ),
    disableUser: (index: number) =>
      notified(
        write(
          (sql) =>
            sql`UPDATE users SET status = 'disabled' WHERE application_id = ${app.id} AND id = ${userId(index)}`,
        ),
        undefined,
        undefined,
        userId(index),
      ),
    removeMember: (index: number, channel = 0) =>
      notified(
        write(
          (sql) =>
            sql`UPDATE channel_participants SET left_at = NOW() WHERE channel_id = ${channelId(channel)} AND user_id = ${userId(index)}`,
        ),
        channelId(channel),
        undefined,
      ),
    // Makes `index` (or every member) an admin of the channel, or not.
    setAdmin: (index: number | "all", isAdmin: boolean, channel = 0) =>
      notified(
        write(
          (sql) =>
            sql`UPDATE channel_participants SET is_admin = ${isAdmin} WHERE channel_id = ${channelId(channel)} AND (${index === "all"} OR user_id = ${index === "all" ? "" : userId(index)})`,
        ),
        channelId(channel),
        undefined,
      ),
    deleteChannel: (channel = 0) =>
      write((sql) =>
        Effect.gen(function* () {
          yield* sql`DELETE FROM channel_participants WHERE channel_id = ${channelId(channel)}`;
          yield* sql`DELETE FROM channels WHERE id = ${channelId(channel)}`;
        }),
      ),
    // Runs `effect` while `table` does not exist, so every statement reading
    // it fails in Postgres (42P01).
    withoutTable: <A, E, R>(table: string, effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        write(
          (sql) =>
            sql`ALTER TABLE ${sql(table)} RENAME TO ${sql(`${table}_unavailable`)}`,
        ),
        () => effect,
        () =>
          write(
            (sql) =>
              sql`ALTER TABLE ${sql(`${table}_unavailable`)} RENAME TO ${sql(table)}`,
          ),
      ),
  };
};

export type DeliveryFixture = ReturnType<typeof deliveryFixture>;
