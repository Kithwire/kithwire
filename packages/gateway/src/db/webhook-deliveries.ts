import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { Metrics } from "../observability/metrics";
import { BigintColumn, JsonbObjectColumn, TimestamptzColumn } from "./columns";
import { keysetPage } from "./keyset-page";
import { uuidArray } from "./pg-codecs";
import {
  WEBHOOK_ENDPOINT_COLUMNS,
  WebhookEndpointRow,
} from "./webhook-endpoints";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

export const DeliveryStatus = Schema.Literals(["pending", "delivered", "dead"]);
export type DeliveryStatus = typeof DeliveryStatus.Type;

// Recorded on a delivery given up on because it waited past retention.
export const EXPIRED_ERROR = "expired";

// A delivery this gateway holds the claim of, with what sending it needs
// from its endpoint as the endpoint was at the claim.
export const ClaimedDelivery = Schema.Struct({
  id: BigintColumn,
  endpoint_id: Schema.String,
  application_id: Schema.String,
  event_id: Schema.String,
  event_type: Schema.String,
  channel_id: Schema.NullOr(Schema.String),
  data: JsonbObjectColumn,
  event_at: TimestamptzColumn,
  // This attempt's number, from 1: what the receiver and an Operator see.
  attempts: Schema.Int,
  // This claim's own name: only its holder settles the delivery.
  claim_token: Schema.String,
  // The endpoint's generation at the claim; a later one voids the claim.
  generation: Schema.Int,
  url: Schema.String,
  // The endpoint sends content, under the grant the delivery's content was
  // stored under.
  include_content: Schema.Boolean,
  secret_kid: Schema.String,
  secret_sealed: Schema.String,
});
export type ClaimedDelivery = typeof ClaimedDelivery.Type;

// A delivery as the Admin API lists it: never the event's data.
export const DeliveryRow = Schema.Struct({
  id: BigintColumn,
  endpoint_id: Schema.String,
  event_id: Schema.String,
  event_type: Schema.String,
  channel_id: Schema.NullOr(Schema.String),
  status: DeliveryStatus,
  attempts: Schema.Int,
  event_at: TimestamptzColumn,
  // When a pending delivery is due (its lease's end while a request is in
  // flight); null once it is delivered or dead.
  next_attempt_at: Schema.NullOr(TimestamptzColumn),
  last_attempt_at: Schema.NullOr(TimestamptzColumn),
  response_status: Schema.NullOr(Schema.Int),
  last_error: Schema.NullOr(Schema.String),
  delivered_at: Schema.NullOr(TimestamptzColumn),
});
export type DeliveryRow = typeof DeliveryRow.Type;

const LISTED_COLUMNS =
  "d.id, d.endpoint_id, d.event_id, d.event_type, d.channel_id, d.status, d.attempts, d.event_at, CASE WHEN d.status = 'pending' THEN d.next_attempt_at END AS next_attempt_at, d.last_attempt_at, d.response_status, d.last_error, CASE WHEN d.status = 'delivered' THEN d.completed_at END AS delivered_at";

// Names one claim of one delivery. A statement that takes it changes the row
// only while that claim is the row's current one: a redelivery, an expiry or
// a later claim has replaced the token otherwise.
const Claim = Schema.Struct({ id: BigintColumn, token: Schema.String });
export type DeliveryClaim = typeof Claim.Type;

export interface DeliveryOutcome extends DeliveryClaim {
  readonly at: Date;
  readonly responseStatus: number | null;
}

const DeliveryRef = Schema.Struct({
  app: Schema.String,
  endpointId: Schema.String,
  id: BigintColumn,
});
const Settled = Schema.Struct({
  ...Claim.fields,
  at: Schema.Date,
  responseStatus: Schema.NullOr(Schema.Int),
});
const Count = Schema.Struct({ count: Schema.Int });
// The row a settlement changed: none when its claim was no longer current.
const Settlement = Schema.Struct({ id: BigintColumn });
const Aged = Schema.Struct({
  before: Schema.Date,
  now: Schema.Date,
  limit: Schema.Int,
});

// The backlog gauges stop counting here: their reads stay bounded however
// far behind an endpoint or the worker is.
export const PENDING_COUNT_MAX = 100_000;

export interface ClaimRequest {
  readonly now: Date;
  readonly leaseUntil: Date;
  readonly limit: number;
  // At most this many deliveries of one endpoint are in flight on a gateway.
  readonly perEndpoint: number;
  // The endpoint of each delivery this gateway has in flight, once each.
  readonly inFlight: ReadonlyArray<string>;
}

export interface Redelivery {
  readonly endpoint: WebhookEndpointRow;
  readonly delivery: Option.Option<DeliveryRow>;
}

export interface ExpansionBacklog {
  readonly count: number;
  readonly oldestSeconds: number;
}

export interface Expansion {
  // Events taken from webhook_events, and the deliveries they became.
  readonly events: number;
  readonly deliveries: number;
}

const readQueries = (read: PgClient.PgClient) => {
  const listed = read.literal(LISTED_COLUMNS);
  return {
    page: SqlSchema.findAll({
      Request: Schema.Struct({
        app: Schema.String,
        endpointId: Schema.String,
        before: Schema.NullOr(BigintColumn),
        fetchLimit: Schema.Int,
      }),
      Result: DeliveryRow,
      execute: ({ app, endpointId, before, fetchLimit }) =>
        read`SELECT ${listed} FROM webhook_deliveries d
          WHERE d.endpoint_id = ${endpointId}::uuid AND d.application_id = ${app}
            AND (${before}::int8 IS NULL OR d.id < ${before}::int8)
          ORDER BY d.id DESC LIMIT ${fetchLimit}`,
    }),
    // What is waiting on endpoints that are enabled.
    pending: SqlSchema.findOne({
      Request: Schema.Void,
      Result: Count,
      execute: () =>
        read`SELECT count(*)::int AS count FROM (
            SELECT 1 FROM webhook_deliveries d
            JOIN webhook_endpoints e ON e.id = d.endpoint_id AND e.enabled
            WHERE d.status = 'pending' LIMIT ${PENDING_COUNT_MAX}
          ) AS waiting`,
    }),
    // The events waiting to be expanded, and how long ago the next one to
    // be expanded was recorded (database clock; 0 with none).
    unexpanded: SqlSchema.findOne({
      Request: Schema.Void,
      Result: Schema.Struct({
        count: Schema.Int,
        oldestSeconds: Schema.Number,
      }),
      execute: () =>
        read`SELECT (SELECT count(*)::int FROM (
              SELECT 1 FROM webhook_events LIMIT ${PENDING_COUNT_MAX}
            ) AS waiting) AS count,
          COALESCE((SELECT extract(epoch FROM clock_timestamp() - recorded_at)
            FROM webhook_events ORDER BY seq LIMIT 1), 0)::float8 AS "oldestSeconds"`,
    }),
  };
};

const intakeQueries = (sql: PgClient.PgClient) => ({
  // Takes the oldest recorded events and writes one delivery, due at once,
  // for every endpoint the event was recorded for (sql/017: what the
  // recording saw) that is still enabled, not since disabled and enabled
  // again (its enable grant unchanged), and subscribed to the type. An event
  // and its deliveries change hands in this one statement, so each event is
  // expanded once however many gateways run it; an event nobody is owed any
  // more is dropped. Content goes only into the rows of endpoints the event
  // was recorded as a reader for, under the content grant they still hold.
  expand: SqlSchema.findOne({
    Request: Schema.Struct({ now: Schema.Date, limit: Schema.Int }),
    Result: Schema.Struct({ events: Schema.Int, deliveries: Schema.Int }),
    execute: ({ now, limit }) =>
      sql`WITH picked AS (
          SELECT seq FROM webhook_events ORDER BY seq
          FOR UPDATE SKIP LOCKED LIMIT ${limit}
        ), taken AS (
          DELETE FROM webhook_events v USING picked p WHERE v.seq = p.seq
          RETURNING v.seq, v.event_id, v.application_id, v.event_type,
            v.channel_id, v.data, v.content, v.endpoints, v.readers, v.event_at
        ), owed AS (
          SELECT t.*, e.id AS endpoint_id,
            CASE WHEN t.content IS NOT NULL AND e.include_content
              AND e.id::text || ':' || e.content_grant = ANY (t.readers)
              THEN e.content_grant END AS content_grant
          FROM taken t JOIN webhook_endpoints e
            ON e.application_id = t.application_id
            AND e.id::text || ':' || e.enable_grant = ANY (t.endpoints)
            AND e.enabled AND t.event_type = ANY (e.events)
        ), made AS (
          INSERT INTO webhook_deliveries
            (endpoint_id, application_id, event_id, event_type, channel_id, data, content_grant, event_at, next_attempt_at, queued_at)
          SELECT o.endpoint_id, o.application_id, o.event_id, o.event_type, o.channel_id,
            CASE WHEN o.content_grant IS NULL THEN o.data ELSE o.data || o.content END,
            o.content_grant, o.event_at, ${now}, ${now}
          FROM owed o
          ORDER BY o.seq, o.endpoint_id
          RETURNING 1
        ) SELECT (SELECT count(*)::int FROM taken) AS events,
            (SELECT count(*)::int FROM made) AS deliveries`,
  }),
  // Due deliveries of enabled endpoints, oldest due first, each claimed by
  // this gateway until `leaseUntil` under a token of its own: another
  // gateway skips a locked row now and sees its lease afterwards. An attempt
  // counts from its claim, so a gateway that dies mid-request has spent one.
  // Each endpoint yields at most `perEndpoint` less what this gateway already
  // has in flight for it: an endpoint that answers slowly cannot take every
  // slot. A new delivery is due from its recording, so it does not overtake
  // a retry that fell due before it.
  claim: SqlSchema.findAll({
    Request: Schema.Struct({
      now: Schema.Date,
      leaseUntil: Schema.Date,
      limit: Schema.Int,
      perEndpoint: Schema.Int,
      inFlight: Schema.Array(Schema.String),
    }),
    Result: ClaimedDelivery,
    execute: ({ now, leaseUntil, limit, perEndpoint, inFlight }) =>
      sql`WITH due AS (
          SELECT d.id FROM webhook_endpoints e
          LEFT JOIN (
            SELECT id, count(*)::int AS held
            FROM unnest(${uuidArray(inFlight)}) AS id GROUP BY id
          ) busy ON busy.id = e.id
          CROSS JOIN LATERAL (
            SELECT p.id, p.next_attempt_at FROM webhook_deliveries p
            WHERE p.endpoint_id = e.id AND p.status = 'pending'
              AND p.next_attempt_at <= ${now}
            ORDER BY p.next_attempt_at, p.id
            LIMIT GREATEST(${perEndpoint}::int - COALESCE(busy.held, 0), 0)
            FOR UPDATE SKIP LOCKED
          ) d
          WHERE e.enabled
          ORDER BY d.next_attempt_at, d.id
          LIMIT ${limit}
        )
        UPDATE webhook_deliveries d
        SET attempts = d.attempts + 1, next_attempt_at = ${leaseUntil}, claim_token = gen_random_uuid()
        FROM due, webhook_endpoints e
        WHERE d.id = due.id AND e.id = d.endpoint_id
        RETURNING d.id, d.endpoint_id, d.application_id, d.event_id, d.event_type, d.channel_id, d.data, d.event_at, d.attempts, d.claim_token, e.generation, e.url, COALESCE(e.include_content AND d.content_grant = e.content_grant, false) AS include_content, e.secret_kid, e.secret_sealed`,
  }),
});

const claimQueries = (sql: PgClient.PgClient) => ({
  // The last statement before a request leaves: true while the claim is the
  // delivery's current one and its endpoint is enabled and unchanged since
  // the claim. It also stamps the request's start.
  handoff: SqlSchema.findOneOption({
    Request: Schema.Struct({
      ...Claim.fields,
      generation: Schema.Int,
      at: Schema.Date,
    }),
    Result: Schema.Struct({ id: BigintColumn }),
    execute: ({ id, token, generation, at }) =>
      sql`UPDATE webhook_deliveries d SET last_attempt_at = ${at}
        FROM webhook_endpoints e
        WHERE d.id = ${id} AND d.claim_token = ${token}::uuid AND d.status = 'pending'
          AND e.id = d.endpoint_id AND e.enabled AND e.generation = ${generation}
        RETURNING d.id`,
  }),
  // Gives a claim back unspent: due again, for whoever claims it next.
  release: SqlSchema.findOneOption({
    Request: Schema.Struct({ ...Claim.fields, now: Schema.Date }),
    Result: Settlement,
    execute: ({ id, token, now }) =>
      sql`UPDATE webhook_deliveries SET attempts = attempts - 1, next_attempt_at = ${now}, claim_token = NULL
        WHERE id = ${id} AND claim_token = ${token}::uuid AND status = 'pending'
        RETURNING id`,
  }),
  delivered: SqlSchema.findOneOption({
    Request: Settled,
    Result: Settlement,
    execute: ({ id, token, at, responseStatus }) =>
      sql`UPDATE webhook_deliveries SET status = 'delivered', completed_at = ${at}, response_status = ${responseStatus}, last_error = NULL, claim_token = NULL
        WHERE id = ${id} AND claim_token = ${token}::uuid AND status = 'pending'
        RETURNING id`,
  }),
  // Retried at `retryAt`, or dead when there is none.
  failed: SqlSchema.findOneOption({
    Result: Settlement,
    Request: Schema.Struct({
      ...Settled.fields,
      error: Schema.String,
      retryAt: Schema.NullOr(Schema.Date),
    }),
    execute: ({ id, token, at, responseStatus, error, retryAt }) =>
      sql`UPDATE webhook_deliveries SET
          status = CASE WHEN ${retryAt}::timestamptz IS NULL THEN 'dead' ELSE 'pending' END,
          completed_at = CASE WHEN ${retryAt}::timestamptz IS NULL THEN ${at}::timestamptz END,
          next_attempt_at = COALESCE(${retryAt}::timestamptz, next_attempt_at),
          response_status = ${responseStatus}, last_error = ${error}, claim_token = NULL
        WHERE id = ${id} AND claim_token = ${token}::uuid AND status = 'pending'
        RETURNING id`,
  }),
});

const upkeepQueries = (sql: PgClient.PgClient) => {
  const listed = sql.literal(LISTED_COLUMNS);
  const endpointColumns = sql.literal(WEBHOOK_ENDPOINT_COLUMNS);
  return {
    // The endpoint a redelivery is for, held until the redelivery commits:
    // a change to it either committed first, and is what this reads, or
    // waits for the redelivery.
    lockEndpoint: SqlSchema.findOneOption({
      Request: Schema.Struct({ app: Schema.String, endpointId: Schema.String }),
      Result: WebhookEndpointRow,
      execute: ({ app, endpointId }) =>
        sql`SELECT ${endpointColumns} FROM webhook_endpoints
          WHERE application_id = ${app} AND id = ${endpointId}::uuid FOR SHARE`,
    }),
    // Due again at once, with its attempts to spend anew and the same event
    // id. Whatever claim the row had is void: a request still in flight for
    // it settles nothing.
    redeliver: SqlSchema.findOneOption({
      Request: Schema.Struct({ ...DeliveryRef.fields, now: Schema.Date }),
      Result: DeliveryRow,
      execute: ({ app, endpointId, id, now }) =>
        sql`UPDATE webhook_deliveries d SET status = 'pending', attempts = 0, next_attempt_at = ${now}, queued_at = ${now}, claim_token = NULL, completed_at = NULL, response_status = NULL, last_error = NULL
          WHERE d.id = ${id} AND d.endpoint_id = ${endpointId}::uuid AND d.application_id = ${app}
          RETURNING ${listed}`,
    }),
    // One bounded batch of deliveries that have waited since before `before`
    // (on a disabled, deleted or failing endpoint): dead, as `expired`, and
    // from then on kept like any completed delivery.
    expire: SqlSchema.findOne({
      Request: Aged,
      Result: Count,
      execute: ({ before, now, limit }) =>
        sql`WITH old AS (
            SELECT id FROM webhook_deliveries
            WHERE status = 'pending' AND queued_at < ${before}
            ORDER BY queued_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
          ), gone AS (
            UPDATE webhook_deliveries d
            SET status = 'dead', last_error = ${EXPIRED_ERROR}, completed_at = ${now}, claim_token = NULL
            FROM old WHERE d.id = old.id RETURNING 1
          ) SELECT count(*)::int AS count FROM gone`,
    }),
    // One bounded batch of deliveries completed before `before`. A pending
    // delivery is never removed.
    prune: SqlSchema.findOne({
      Request: Schema.Struct({ before: Schema.Date, limit: Schema.Int }),
      Result: Count,
      execute: ({ before, limit }) =>
        sql`WITH old AS (
            SELECT id FROM webhook_deliveries
            WHERE status <> 'pending' AND completed_at < ${before}
            ORDER BY completed_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
          ), gone AS (
            DELETE FROM webhook_deliveries d USING old WHERE d.id = old.id RETURNING 1
          ) SELECT count(*)::int AS count FROM gone`,
    }),
  };
};

// Webhook delivery intent and history. Events are recorded by the
// outbox dispatcher and by triggers (sql/017); `expand` turns them into the
// rows everything else here works on.
export class WebhookDeliveryRepository extends Context.Service<
  WebhookDeliveryRepository,
  {
    expand(now: Date, limit: number): Effect.Effect<Expansion>;
    claim(request: ClaimRequest): Effect.Effect<ReadonlyArray<ClaimedDelivery>>;
    // False when the request must not be sent: the claim is no longer the
    // delivery's, or its endpoint was disabled, changed or deleted since.
    handoff(
      claim: DeliveryClaim & { readonly generation: number; readonly at: Date },
    ): Effect.Effect<boolean>;
    // Each settlement answers whether it changed the delivery: false when
    // the claim is no longer its current one (a redelivery, an expiry or a
    // later claim replaced it), and the outcome is then nobody's.
    release(
      claim: DeliveryClaim & { readonly now: Date },
    ): Effect.Effect<boolean>;
    delivered(outcome: DeliveryOutcome): Effect.Effect<boolean>;
    failed(
      outcome: DeliveryOutcome & {
        readonly error: string;
        readonly retryAt: Date | null;
      },
    ): Effect.Effect<boolean>;
    // An endpoint's deliveries, newest first, before the delivery `before`.
    list(
      app: string,
      endpointId: string,
      before: number | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly items: ReadonlyArray<DeliveryRow>;
      readonly next: number | undefined;
    }>;
    // None when the endpoint does not exist; otherwise the endpoint as it
    // stands when the redelivery commits, and the delivery, none when the
    // endpoint has no such delivery.
    redeliver(
      app: string,
      endpointId: string,
      id: number,
      now: Date,
    ): Effect.Effect<Option.Option<Redelivery>>;
    // One bounded batch each; the number of rows changed.
    expire(before: Date, now: Date, limit: number): Effect.Effect<number>;
    prune(before: Date, limit: number): Effect.Effect<number>;
    // How many deliveries wait on enabled endpoints, and how many events
    // wait to be expanded, each up to PENDING_COUNT_MAX, with the age of the
    // next event to be expanded.
    pending(): Effect.Effect<number>;
    unexpanded(): Effect.Effect<ExpansionBacklog>;
  }
>()("@kithwire/gateway/db/WebhookDeliveryRepository") {
  static readonly layer = Layer.effect(
    WebhookDeliveryRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const reads = readQueries(yield* ReadDatabase);
      const intake = intakeQueries(sql);
      const claims = claimQueries(sql);
      const upkeep = upkeepQueries(sql);
      const call = repositoryCall(yield* Metrics);
      const counted = <A>(
        query: Effect.Effect<{ readonly count: number }, A>,
      ) => Effect.map(query, ({ count }) => count);
      return WebhookDeliveryRepository.of({
        expand: Effect.fn("WebhookDeliveryRepository.expand")(
          (now: Date, limit: number) => intake.expand({ now, limit }),
          call,
        ),
        claim: Effect.fn("WebhookDeliveryRepository.claim")(
          (request: ClaimRequest) =>
            intake.claim({ ...request, inFlight: [...request.inFlight] }),
          call,
        ),
        handoff: Effect.fn("WebhookDeliveryRepository.handoff")(
          (claim: Parameters<typeof claims.handoff>[0]) =>
            Effect.map(claims.handoff(claim), Option.isSome),
          call,
        ),
        release: Effect.fn("WebhookDeliveryRepository.release")(
          (claim: Parameters<typeof claims.release>[0]) =>
            Effect.map(claims.release(claim), Option.isSome),
          call,
        ),
        delivered: Effect.fn("WebhookDeliveryRepository.delivered")(
          (outcome: Parameters<typeof claims.delivered>[0]) =>
            Effect.map(claims.delivered(outcome), Option.isSome),
          call,
        ),
        failed: Effect.fn("WebhookDeliveryRepository.failed")(
          (outcome: Parameters<typeof claims.failed>[0]) =>
            Effect.map(claims.failed(outcome), Option.isSome),
          call,
        ),
        list: Effect.fn("WebhookDeliveryRepository.list")(function* (
          app: string,
          endpointId: string,
          before: number | undefined,
          limit: number,
        ) {
          const rows = yield* reads.page({
            app,
            endpointId,
            before: before ?? null,
            fetchLimit: limit + 1,
          });
          return keysetPage(rows, limit, (row) => row.id);
        }, call),
        redeliver: Effect.fn("WebhookDeliveryRepository.redeliver")(
          (app: string, endpointId: string, id: number, now: Date) =>
            sql.withTransaction(
              Effect.gen(function* () {
                const endpoint = yield* upkeep.lockEndpoint({
                  app,
                  endpointId,
                });
                if (Option.isNone(endpoint)) return Option.none();
                const delivery = yield* upkeep.redeliver({
                  app,
                  endpointId,
                  id,
                  now,
                });
                return Option.some({ endpoint: endpoint.value, delivery });
              }),
            ),
          call,
        ),
        expire: Effect.fn("WebhookDeliveryRepository.expire")(
          (before: Date, now: Date, limit: number) =>
            counted(upkeep.expire({ before, now, limit })),
          call,
        ),
        prune: Effect.fn("WebhookDeliveryRepository.prune")(
          (before: Date, limit: number) =>
            counted(upkeep.prune({ before, limit })),
          call,
        ),
        pending: Effect.fn("WebhookDeliveryRepository.pending")(
          () => counted(reads.pending()),
          call,
        ),
        unexpanded: Effect.fn("WebhookDeliveryRepository.unexpanded")(
          () => reads.unexpanded(),
          call,
        ),
      });
    }),
  );
}
