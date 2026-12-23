import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import type { SealedSecret } from "../auth/sealed-secrets";
import { Metrics } from "../observability/metrics";
import { TimestamptzColumn } from "./columns";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

// What the Admin API reads: never the credential.
const COLUMNS =
  "application_id, project_id, client_email, enabled, include_content, updated_by, created_at, updated_at, last_sent_at, last_error, last_error_at";

export const PushConfigRow = Schema.Struct({
  application_id: Schema.String,
  project_id: Schema.String,
  client_email: Schema.String,
  enabled: Schema.Boolean,
  include_content: Schema.Boolean,
  updated_by: Schema.NullOr(Schema.String),
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
  last_sent_at: Schema.NullOr(TimestamptzColumn),
  last_error: Schema.NullOr(Schema.String),
  last_error_at: Schema.NullOr(TimestamptzColumn),
});
export type PushConfigRow = typeof PushConfigRow.Type;

export const PushCredentialRow = Schema.Struct({
  project_id: Schema.String,
  client_email: Schema.String,
  include_content: Schema.Boolean,
  generation: Schema.Int,
  credential_kid: Schema.String,
  credential_sealed: Schema.String,
});
export type PushCredentialRow = typeof PushCredentialRow.Type;

export interface NewPushCredential extends SealedSecret {
  readonly projectId: string;
  readonly clientEmail: string;
}

// Only the fields given change.
export interface PushConfigChanges {
  readonly credential?: NewPushCredential | undefined;
  readonly enabled?: boolean | undefined;
  readonly includeContent?: boolean | undefined;
}

const App = Schema.String;
const Settings = Schema.Struct({
  app: App,
  updatedBy: Schema.NullOr(Schema.String),
  contentAllowed: Schema.Boolean,
  projectId: Schema.NullOr(Schema.String),
  clientEmail: Schema.NullOr(Schema.String),
  kid: Schema.NullOr(Schema.String),
  sealed: Schema.NullOr(Schema.String),
  enabled: Schema.NullOr(Schema.Boolean),
  includeContent: Schema.NullOr(Schema.Boolean),
});

const configQueries = (sql: PgClient.PgClient) => {
  const columns = sql.literal(COLUMNS);
  return {
    find: SqlSchema.findOneOption({
      Request: App,
      Result: PushConfigRow,
      execute: (app) =>
        sql`SELECT ${columns} FROM push_configs WHERE application_id = ${app}`,
    }),
    credential: SqlSchema.findOneOption({
      Request: App,
      Result: PushCredentialRow,
      execute: (app) =>
        sql`SELECT project_id, client_email, include_content, generation, credential_kid, credential_sealed
          FROM push_configs WHERE application_id = ${app}`,
    }),
    // `contentAllowed` false applies the change only if it leaves the
    // configuration without include_content: checked in the statement, so a
    // concurrent change of that flag cannot slip past the handler's check.
    // New credentials are a new generation, and forget how the old ones fared.
    update: SqlSchema.findOneOption({
      Request: Settings,
      Result: PushConfigRow,
      execute: (change) =>
        sql`UPDATE push_configs SET
            project_id = COALESCE(${change.projectId}::text, project_id),
            client_email = COALESCE(${change.clientEmail}::text, client_email),
            credential_kid = COALESCE(${change.kid}::text, credential_kid),
            credential_sealed = COALESCE(${change.sealed}::text, credential_sealed),
            enabled = COALESCE(${change.enabled}::boolean, enabled),
            include_content = COALESCE(${change.includeContent}::boolean, include_content),
            generation = CASE WHEN ${change.sealed}::text IS NULL THEN generation ELSE generation + 1 END,
            last_sent_at = CASE WHEN ${change.sealed}::text IS NULL THEN last_sent_at END,
            last_error = CASE WHEN ${change.sealed}::text IS NULL THEN last_error END,
            last_error_at = CASE WHEN ${change.sealed}::text IS NULL THEN last_error_at END,
            updated_by = ${change.updatedBy}, updated_at = NOW()
          WHERE application_id = ${change.app}
            AND (${change.contentAllowed} OR NOT COALESCE(${change.includeContent}::boolean, include_content))
          RETURNING ${columns}`,
    }),
    // None when a configuration was created meanwhile.
    insert: SqlSchema.findOneOption({
      Request: Settings,
      Result: PushConfigRow,
      execute: (config) =>
        sql`INSERT INTO push_configs
            (application_id, project_id, client_email, enabled, include_content, credential_kid, credential_sealed, updated_by)
          VALUES (${config.app}, ${config.projectId}, ${config.clientEmail}, ${config.enabled ?? true}, ${config.includeContent ?? false}, ${config.kid}, ${config.sealed}, ${config.updatedBy})
          ON CONFLICT (application_id) DO NOTHING
          RETURNING ${columns}`,
    }),
    remove: SqlSchema.findOneOption({
      Request: App,
      Result: PushConfigRow,
      execute: (app) =>
        sql`DELETE FROM push_configs WHERE application_id = ${app} RETURNING ${columns}`,
    }),
    // Nothing already waiting is sent once push is off.
    dropEvents: SqlSchema.void({
      Request: App,
      execute: (app) =>
        sql`DELETE FROM push_events WHERE application_id = ${app}`,
    }),
    dropDeliveries: SqlSchema.void({
      Request: App,
      execute: (app) =>
        sql`DELETE FROM push_deliveries WHERE application_id = ${app}`,
    }),
  };
};

const Outcome = Schema.Struct({
  app: App,
  generation: Schema.Int,
  at: Schema.Date,
});

// How often a delivery outcome may rewrite an Application's row: every push
// of a busy Application would otherwise queue on it.
const STATUS_INTERVAL = "1 minute";

const statusQueries = (sql: PgClient.PgClient) => ({
  sent: SqlSchema.void({
    Request: Outcome,
    execute: ({ app, generation, at }) =>
      sql`UPDATE push_configs SET last_sent_at = ${at}, last_error = NULL, last_error_at = NULL
        WHERE application_id = ${app} AND generation = ${generation}
          AND (last_error IS NOT NULL OR last_sent_at IS NULL
            OR last_sent_at < ${at}::timestamptz - ${STATUS_INTERVAL}::interval)`,
  }),
  failed: SqlSchema.void({
    Request: Schema.Struct({ ...Outcome.fields, error: Schema.String }),
    execute: ({ app, generation, at, error }) =>
      sql`UPDATE push_configs SET last_error = ${error}, last_error_at = ${at}
        WHERE application_id = ${app} AND generation = ${generation}
          AND (last_error IS DISTINCT FROM ${error}
            OR last_error_at < ${at}::timestamptz - ${STATUS_INTERVAL}::interval)`,
  }),
});

const Stored = Schema.Struct({
  id: Schema.String,
  kid: Schema.String,
  sealed: Schema.String,
});

const rotationQueries = (sql: PgClient.PgClient) => ({
  sealedUnderOtherKey: SqlSchema.findAll({
    Request: Schema.String,
    Result: Stored,
    execute: (kid) =>
      sql`SELECT application_id AS id, credential_kid AS kid, credential_sealed AS sealed
        FROM push_configs WHERE credential_kid <> ${kid}`,
  }),
  sealingKeys: SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ kid: Schema.String, secrets: Schema.Int }),
    execute: () =>
      sql`SELECT credential_kid AS kid, count(*)::int AS secrets
        FROM push_configs GROUP BY credential_kid ORDER BY credential_kid`,
  }),
  reseal: SqlSchema.findOneOption({
    Request: Schema.Struct({ ...Stored.fields, from: Schema.String }),
    Result: Schema.Struct({ application_id: Schema.String }),
    execute: ({ id, from, kid, sealed }) =>
      sql`UPDATE push_configs SET credential_kid = ${kid}, credential_sealed = ${sealed}
        WHERE application_id = ${id} AND credential_sealed = ${from}
        RETURNING application_id`,
  }),
});

// An Application's Firebase credentials and push settings.
export class PushConfigRepository extends Context.Service<
  PushConfigRepository,
  {
    find(app: string): Effect.Effect<Option.Option<PushConfigRow>>;
    // The sealed credential, for sending.
    credential(app: string): Effect.Effect<Option.Option<PushCredentialRow>>;
    // Changes the configuration, or creates it when there is none and a
    // credential is given. None when there is none and no credential, or,
    // with `contentAllowed` false, when it would be left with
    // include_content. Turning push off drops what is waiting to be sent.
    save(
      app: string,
      changes: PushConfigChanges,
      by: { readonly actor: string; readonly contentAllowed: boolean },
    ): Effect.Effect<Option.Option<PushConfigRow>>;
    remove(app: string): Effect.Effect<Option.Option<PushConfigRow>>;
    // What became of a push, for Operators to see; ignored when the
    // credentials changed since.
    sent(app: string, generation: number, at: Date): Effect.Effect<void>;
    failed(
      app: string,
      generation: number,
      at: Date,
      error: string,
    ): Effect.Effect<void>;
    // What auth/secret-rotation.ts asks of a store of sealed secrets.
    sealedUnderOtherKey(
      kid: string,
    ): Effect.Effect<ReadonlyArray<typeof Stored.Type>>;
    sealingKeys(): Effect.Effect<
      ReadonlyArray<{ readonly kid: string; readonly secrets: number }>
    >;
    reseal(
      id: string,
      from: string,
      secret: SealedSecret,
    ): Effect.Effect<boolean>;
  }
>()("@kithwire/gateway/db/PushConfigRepository") {
  static readonly layer = Layer.effect(
    PushConfigRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const reads = configQueries(yield* ReadDatabase);
      const writes = configQueries(sql);
      const status = statusQueries(sql);
      const rotation = rotationQueries(sql);
      const call = repositoryCall(yield* Metrics);
      const drop = (app: string) =>
        Effect.andThen(writes.dropEvents(app), writes.dropDeliveries(app));

      return PushConfigRepository.of({
        find: Effect.fn("PushConfigRepository.find")(reads.find, call),
        credential: Effect.fn("PushConfigRepository.credential")(
          reads.credential,
          call,
        ),
        save: Effect.fn("PushConfigRepository.save")(
          (
            app: string,
            { credential, enabled, includeContent }: PushConfigChanges,
            {
              actor,
              contentAllowed,
            }: { readonly actor: string; readonly contentAllowed: boolean },
          ) => {
            const settings = {
              app,
              updatedBy: actor,
              contentAllowed,
              projectId: credential?.projectId ?? null,
              clientEmail: credential?.clientEmail ?? null,
              kid: credential?.kid ?? null,
              sealed: credential?.sealed ?? null,
              enabled: enabled ?? null,
              includeContent: includeContent ?? null,
            };
            return sql.withTransaction(
              Effect.gen(function* () {
                if (credential !== undefined) {
                  const created =
                    contentAllowed || includeContent !== true
                      ? yield* writes.insert(settings)
                      : Option.none();
                  if (Option.isSome(created)) return created;
                }
                const updated = yield* writes.update(settings);
                if (Option.isSome(updated) && !updated.value.enabled)
                  yield* drop(app);
                return updated;
              }),
            );
          },
          call,
        ),
        remove: Effect.fn("PushConfigRepository.remove")(
          (app: string) =>
            sql.withTransaction(Effect.tap(writes.remove(app), drop(app))),
          call,
        ),
        sent: Effect.fn("PushConfigRepository.sent")(
          (app: string, generation: number, at: Date) =>
            status.sent({ app, generation, at }),
          call,
        ),
        failed: Effect.fn("PushConfigRepository.failed")(
          (app: string, generation: number, at: Date, error: string) =>
            status.failed({ app, generation, at, error }),
          call,
        ),
        sealedUnderOtherKey: Effect.fn(
          "PushConfigRepository.sealedUnderOtherKey",
        )(rotation.sealedUnderOtherKey, call),
        sealingKeys: Effect.fn("PushConfigRepository.sealingKeys")(
          () => rotation.sealingKeys(),
          call,
        ),
        reseal: Effect.fn("PushConfigRepository.reseal")(
          (id: string, from: string, secret: SealedSecret) =>
            Effect.map(rotation.reseal({ id, from, ...secret }), Option.isSome),
          call,
        ),
      });
    }),
  );
}
