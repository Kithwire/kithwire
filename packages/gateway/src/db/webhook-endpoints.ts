import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { Metrics } from "../observability/metrics";
import { TimestamptzColumn } from "./columns";
import { textArray } from "./pg-codecs";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

// More endpoints multiply every event's delivery rows.
export const WEBHOOK_ENDPOINTS_MAX = 20;

// What the Admin API and the delivery worker read of an endpoint; its
// generation and content grant (sql/017) stay in SQL.
export const WEBHOOK_ENDPOINT_COLUMNS =
  "id, application_id, url, description, events, enabled, include_content, secret_kid, secret_sealed, created_by, created_at, updated_at, secret_rolled_at";

const COLUMNS = WEBHOOK_ENDPOINT_COLUMNS;

export const WebhookEndpointRow = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  url: Schema.String,
  description: Schema.String,
  // Checked against the event list when written (sql/017).
  events: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
  include_content: Schema.Boolean,
  secret_kid: Schema.String,
  secret_sealed: Schema.String,
  created_by: Schema.NullOr(Schema.String),
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
  secret_rolled_at: TimestamptzColumn,
});
export type WebhookEndpointRow = typeof WebhookEndpointRow.Type;

export interface NewWebhookEndpoint {
  readonly id: string;
  readonly applicationId: string;
  readonly url: string;
  readonly description: string;
  readonly events: ReadonlyArray<string>;
  readonly enabled: boolean;
  readonly includeContent: boolean;
  readonly secretKid: string;
  readonly secretSealed: string;
  readonly createdBy: string | null;
}

// Only the fields given change.
export interface WebhookEndpointChanges {
  readonly url?: string | undefined;
  readonly description?: string | undefined;
  readonly events?: ReadonlyArray<string> | undefined;
  readonly enabled?: boolean | undefined;
  readonly includeContent?: boolean | undefined;
}

export const SealingKeyUse = Schema.Struct({
  kid: Schema.String,
  endpoints: Schema.Int,
});
export type SealingKeyUse = typeof SealingKeyUse.Type;

const EndpointRef = Schema.Struct({ app: Schema.String, id: Schema.String });
const Sealed = Schema.Struct({ kid: Schema.String, sealed: Schema.String });

const readQueries = (read: PgClient.PgClient) => {
  const columns = read.literal(COLUMNS);
  return {
    // Every endpoint, not a page of them: each one is sent to, so none may
    // be out of sight. Creation keeps an Application within its limit.
    list: SqlSchema.findAll({
      Request: Schema.String,
      Result: WebhookEndpointRow,
      execute: (app) =>
        read`SELECT ${columns} FROM webhook_endpoints WHERE application_id = ${app} ORDER BY created_at DESC, id DESC`,
    }),
    find: SqlSchema.findOneOption({
      Request: EndpointRef,
      Result: WebhookEndpointRow,
      execute: ({ app, id }) =>
        read`SELECT ${columns} FROM webhook_endpoints WHERE application_id = ${app} AND id = ${id}::uuid`,
    }),
  };
};

const writeQueries = (sql: PgClient.PgClient) => {
  const columns = sql.literal(COLUMNS);
  return {
    // Held until the transaction ends, so creations for one Application count
    // its endpoints one after another. NO KEY UPDATE leaves the KEY SHARE locks
    // of the Application's foreign keys free.
    lockApplication: SqlSchema.findOneOption({
      Request: Schema.String,
      Result: Schema.Struct({ id: Schema.String }),
      execute: (app) =>
        sql`SELECT id FROM applications WHERE id = ${app} FOR NO KEY UPDATE`,
    }),
    // None when the Application already has WEBHOOK_ENDPOINTS_MAX endpoints.
    // Counted under lockApplication: the count's snapshot must follow the
    // previous creation's commit.
    insert: SqlSchema.findOneOption({
      Request: Schema.Struct({
        id: Schema.String,
        applicationId: Schema.String,
        url: Schema.String,
        description: Schema.String,
        events: Schema.Array(Schema.String),
        enabled: Schema.Boolean,
        includeContent: Schema.Boolean,
        secretKid: Schema.String,
        secretSealed: Schema.String,
        createdBy: Schema.NullOr(Schema.String),
      }),
      Result: WebhookEndpointRow,
      execute: (endpoint) =>
        sql`INSERT INTO webhook_endpoints (id, application_id, url, description, events, enabled, include_content, secret_kid, secret_sealed, created_by)
        SELECT ${endpoint.id}::uuid, ${endpoint.applicationId}, ${endpoint.url}, ${endpoint.description}, ${textArray(endpoint.events)}, ${endpoint.enabled}, ${endpoint.includeContent}, ${endpoint.secretKid}, ${endpoint.secretSealed}, ${endpoint.createdBy}
        WHERE (SELECT count(*) FROM webhook_endpoints WHERE application_id = ${endpoint.applicationId}) < ${WEBHOOK_ENDPOINTS_MAX}
        RETURNING ${columns}`,
    }),
    // `contentAllowed` false applies the change only if it leaves the endpoint
    // without include_content: checked in the statement, so a concurrent change
    // of that flag cannot slip past the handler's own check.
    //
    // Every change is a new generation: deliveries claimed before it are given
    // back, not sent. Turning include_content on is a new content grant, so
    // content recorded under an earlier one stays held back. Who is owed an
    // event is settled by what its recording saw (sql/017 webhook_interest),
    // so nothing here dates the change. SET reads the row as it was.
    update: SqlSchema.findOneOption({
      Request: Schema.Struct({
        ...EndpointRef.fields,
        contentAllowed: Schema.Boolean,
        url: Schema.NullOr(Schema.String),
        description: Schema.NullOr(Schema.String),
        events: Schema.NullOr(Schema.Array(Schema.String)),
        enabled: Schema.NullOr(Schema.Boolean),
        includeContent: Schema.NullOr(Schema.Boolean),
      }),
      Result: WebhookEndpointRow,
      execute: (change) => {
        const events = change.events === null ? null : textArray(change.events);
        return sql`UPDATE webhook_endpoints SET
          url = COALESCE(${change.url}::text, url),
          description = COALESCE(${change.description}::text, description),
          events = COALESCE(${events}::text[], events),
          enabled = COALESCE(${change.enabled}::boolean, enabled),
          include_content = COALESCE(${change.includeContent}::boolean, include_content),
          updated_at = NOW(),
          generation = generation + 1,
          content_grant = CASE WHEN COALESCE(${change.includeContent}::boolean, include_content) AND NOT include_content
            THEN content_grant + 1 ELSE content_grant END,
          enable_grant = CASE WHEN COALESCE(${change.enabled}::boolean, enabled) AND NOT enabled
            THEN enable_grant + 1 ELSE enable_grant END
        WHERE application_id = ${change.app} AND id = ${change.id}::uuid
          AND (${change.contentAllowed} OR NOT COALESCE(${change.includeContent}::boolean, include_content))
        RETURNING ${columns}`;
      },
    }),
    remove: SqlSchema.findOneOption({
      Request: EndpointRef,
      Result: WebhookEndpointRow,
      execute: ({ app, id }) =>
        sql`DELETE FROM webhook_endpoints WHERE application_id = ${app} AND id = ${id}::uuid RETURNING ${columns}`,
    }),
  };
};

// The signing secret: rolled by an Operator or key, and sealed again when
// the session signing keys rotate (webhooks/secret-rotation.ts).
const secretQueries = (sql: PgClient.PgClient) => {
  const columns = sql.literal(COLUMNS);
  return {
    // A new secret is a new generation: a delivery claimed before it is given
    // back, not signed with the old one.
    roll: SqlSchema.findOneOption({
      Request: Schema.Struct({ ...EndpointRef.fields, ...Sealed.fields }),
      Result: WebhookEndpointRow,
      execute: ({ app, id, kid, sealed }) =>
        sql`UPDATE webhook_endpoints SET secret_kid = ${kid}, secret_sealed = ${sealed}, secret_rolled_at = NOW(), updated_at = NOW(), generation = generation + 1 WHERE application_id = ${app} AND id = ${id}::uuid RETURNING ${columns}`,
    }),
    sealedUnderOtherKey: SqlSchema.findAll({
      Request: Schema.String,
      Result: WebhookEndpointRow,
      execute: (kid) =>
        sql`SELECT ${columns} FROM webhook_endpoints WHERE secret_kid <> ${kid}`,
    }),
    // How many endpoints' secrets are sealed under each signing key.
    sealingKeys: SqlSchema.findAll({
      Request: Schema.Void,
      Result: SealingKeyUse,
      execute: () =>
        sql`SELECT secret_kid AS kid, count(*)::int AS endpoints FROM webhook_endpoints GROUP BY secret_kid ORDER BY secret_kid`,
    }),
    // Only while the secret is the one that was read.
    reseal: SqlSchema.findOneOption({
      Request: Schema.Struct({
        id: Schema.String,
        from: Schema.String,
        ...Sealed.fields,
      }),
      Result: Schema.Struct({ id: Schema.String }),
      execute: ({ id, from, kid, sealed }) =>
        sql`UPDATE webhook_endpoints SET secret_kid = ${kid}, secret_sealed = ${sealed} WHERE id = ${id}::uuid AND secret_sealed = ${from} RETURNING id`,
    }),
  };
};

// An Application's webhook endpoints.
export class WebhookEndpointRepository extends Context.Service<
  WebhookEndpointRepository,
  {
    // Newest first, all of them.
    list(app: string): Effect.Effect<ReadonlyArray<WebhookEndpointRow>>;
    find(
      app: string,
      id: string,
    ): Effect.Effect<Option.Option<WebhookEndpointRow>>;
    // None when the Application has no room for another endpoint, or does
    // not exist. Creations for one Application run one after another.
    create(
      endpoint: NewWebhookEndpoint,
    ): Effect.Effect<Option.Option<WebhookEndpointRow>>;
    // None when the endpoint does not exist or, with `contentAllowed` false,
    // when the change would leave it with include_content.
    update(
      app: string,
      id: string,
      changes: WebhookEndpointChanges,
      contentAllowed: boolean,
    ): Effect.Effect<Option.Option<WebhookEndpointRow>>;
    // A new sealed secret in place.
    roll(
      app: string,
      id: string,
      secret: { readonly kid: string; readonly sealed: string },
    ): Effect.Effect<Option.Option<WebhookEndpointRow>>;
    // Its deliveries stop at once: they are claimed through the endpoint.
    remove(
      app: string,
      id: string,
    ): Effect.Effect<Option.Option<WebhookEndpointRow>>;
    // Endpoints whose secret is sealed under a key other than `kid`.
    sealedUnderOtherKey(
      kid: string,
    ): Effect.Effect<ReadonlyArray<WebhookEndpointRow>>;
    // Every signing key some endpoint's secret is sealed under, deployment-wide.
    sealingKeys(): Effect.Effect<ReadonlyArray<SealingKeyUse>>;
    // False when the secret changed since it was read: not resealed.
    reseal(
      id: string,
      from: string,
      secret: { readonly kid: string; readonly sealed: string },
    ): Effect.Effect<boolean>;
  }
>()("@kithwire/gateway/db/WebhookEndpointRepository") {
  static readonly layer = Layer.effect(
    WebhookEndpointRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const reads = readQueries(yield* ReadDatabase);
      const writes = writeQueries(sql);
      const secrets = secretQueries(sql);
      const call = repositoryCall(yield* Metrics);
      return WebhookEndpointRepository.of({
        list: Effect.fn("WebhookEndpointRepository.list")(reads.list, call),
        find: Effect.fn("WebhookEndpointRepository.find")(
          (app: string, id: string) => reads.find({ app, id }),
          call,
        ),
        create: Effect.fn("WebhookEndpointRepository.create")(
          (endpoint: NewWebhookEndpoint) =>
            sql.withTransaction(
              Effect.gen(function* () {
                yield* writes.lockApplication(endpoint.applicationId);
                return yield* writes.insert({
                  ...endpoint,
                  events: [...endpoint.events],
                });
              }),
            ),
          call,
        ),
        update: Effect.fn("WebhookEndpointRepository.update")(
          (
            app: string,
            id: string,
            changes: WebhookEndpointChanges,
            contentAllowed: boolean,
          ) =>
            writes.update({
              app,
              id,
              contentAllowed,
              url: changes.url ?? null,
              description: changes.description ?? null,
              events: changes.events === undefined ? null : [...changes.events],
              enabled: changes.enabled ?? null,
              includeContent: changes.includeContent ?? null,
            }),
          call,
        ),
        roll: Effect.fn("WebhookEndpointRepository.roll")(
          (
            app: string,
            id: string,
            secret: { readonly kid: string; readonly sealed: string },
          ) => secrets.roll({ app, id, ...secret }),
          call,
        ),
        remove: Effect.fn("WebhookEndpointRepository.remove")(
          (app: string, id: string) => writes.remove({ app, id }),
          call,
        ),
        sealedUnderOtherKey: Effect.fn(
          "WebhookEndpointRepository.sealedUnderOtherKey",
        )(secrets.sealedUnderOtherKey, call),
        sealingKeys: Effect.fn("WebhookEndpointRepository.sealingKeys")(
          () => secrets.sealingKeys(),
          call,
        ),
        reseal: Effect.fn("WebhookEndpointRepository.reseal")(
          (
            id: string,
            from: string,
            secret: { readonly kid: string; readonly sealed: string },
          ) =>
            Effect.map(secrets.reseal({ id, from, ...secret }), Option.isSome),
          call,
        ),
      });
    }),
  );
}
