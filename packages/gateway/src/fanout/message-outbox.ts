import { Cause, Clock, Effect, Layer, Random } from "effect";
import { NotifyDatabase, notifyClientLayer } from "../db/postgres-client";
import { logFailureCause } from "../observability/failure-cause";
import { Metrics } from "../observability/metrics";
import { PushWake } from "../push/wake";
import { WebhookWake } from "../webhooks/wake";
import { OutboxWake } from "./outbox-wake";

export const OUTBOX_BATCH_SIZE = 100;
export const OUTBOX_POLL_MIN_MS = 100;
export const OUTBOX_POLL_MAX_MS = 250;

export const makeOutboxDispatch = Effect.gen(function* () {
  const sql = yield* NotifyDatabase;
  const metrics = yield* Metrics;
  const webhooks = yield* WebhookWake;
  const pushes = yield* PushWake;
  return Effect.fn("MessageOutbox.dispatch")(function* () {
    const start = yield* Clock.currentTimeNanos;
    // Claim, delete and announce in one transaction. Workers never fetch or
    // build another worker's payload; a rollback preserves the whole batch.
    // Migration 012 stores only shard topics, including previously pending rows.
    // The same statement records each Channel's newest created Message in
    // channel_activity: once per Channel per batch, in Channel
    // order like the watermark trigger, and never backwards. It also records
    // each row as one webhook event when an enabled endpoint of the
    // Application subscribes to it: the row is deleted and its
    // event inserted together, so an event is recorded once however many
    // gateways dispatch, and with no endpoint nothing is written. One row
    // per outbox row at most, whatever the number of endpoints: the delivery
    // worker expands events into per-endpoint deliveries outside this
    // statement. Content is built only when an endpoint asks for it. Who is
    // owed the event is what this statement's snapshot sees of the endpoints
    // (webhook_interest): a change committed after it does not reach it.
    // A new Message of an Application with push on is recorded the same way,
    // by id alone, for the push worker (push/delivery-worker.ts).
    const announced = yield* sql<{
      readonly hooks: number;
      readonly pushes: number;
    }>`WITH picked AS (
        SELECT id FROM message_outbox ORDER BY id
        FOR UPDATE SKIP LOCKED LIMIT ${OUTBOX_BATCH_SIZE}
      ), removed AS (
        DELETE FROM message_outbox o USING picked p WHERE o.id = p.id
        RETURNING o.id, o.topic, o.payload, o.channel_id, o.event, o.row_data,
          o.enqueued_at, webhook_event_id(o.id) AS event_id,
          CASE WHEN o.event = 'inserted'
            THEN (o.row_data->>'created_at')::timestamptz END AS created_at
      ), activity AS (
        INSERT INTO channel_activity (channel_id, application_id, last_message_at)
        SELECT r.channel_id, c.application_id, max(r.created_at)
        FROM removed r JOIN channels c ON c.id = r.channel_id
        WHERE r.created_at IS NOT NULL
        GROUP BY r.channel_id, c.application_id ORDER BY r.channel_id
        ON CONFLICT (channel_id) DO UPDATE
          SET last_message_at = GREATEST(channel_activity.last_message_at, EXCLUDED.last_message_at)
          WHERE channel_activity.last_message_at < EXCLUDED.last_message_at
      ), hooks AS (
        INSERT INTO webhook_events
          (event_id, application_id, event_type, channel_id, data, content, endpoints, readers, event_at)
        SELECT r.event_id, c.application_id, webhook_message_event(r.event),
          r.channel_id,
          jsonb_build_object('channel_id', r.channel_id, 'channel_type', c.type,
            'message', webhook_message(r.row_data, false)),
          CASE WHEN cardinality(interest.readers) > 0 AND r.event <> 'deleted' THEN
            jsonb_build_object('message', webhook_message(r.row_data, true)) END,
          interest.endpoints,
          CASE WHEN r.event <> 'deleted' THEN interest.readers ELSE '{}' END,
          r.enqueued_at
        FROM removed r JOIN channels c ON c.id = r.channel_id
        CROSS JOIN LATERAL
          webhook_interest(c.application_id, webhook_message_event(r.event)) interest
        WHERE cardinality(interest.endpoints) > 0
        ORDER BY r.id
        RETURNING 1
      ), pushes AS (
        INSERT INTO push_events (application_id, channel_id, message_id)
        SELECT c.application_id, r.channel_id, (r.row_data->>'id')::bigint
        FROM removed r JOIN channels c ON c.id = r.channel_id
        JOIN push_configs p ON p.application_id = c.application_id AND p.enabled
        WHERE r.event = 'inserted' AND wants_push(r.row_data->'metadata')
        ORDER BY r.id
        RETURNING 1
      ) SELECT pg_notify(topic, payload),
          (SELECT count(*)::int FROM hooks) AS hooks,
          (SELECT count(*)::int FROM pushes) AS pushes
        FROM removed ORDER BY id`;
    const count = announced.length;
    if (count > 0) {
      const end = yield* Clock.currentTimeNanos;
      metrics.postCommitNotifySeconds.observe(Number(end - start) / 1e9);
    }
    if ((announced[0]?.hooks ?? 0) > 0) yield* webhooks.signal;
    if ((announced[0]?.pushes ?? 0) > 0) yield* pushes.signal;
    return count;
  });
});

export const messageOutboxLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const dispatch = yield* makeOutboxDispatch;
    const metrics = yield* Metrics;
    const wake = yield* OutboxWake;
    yield* Effect.gen(function* () {
      let count: number;
      do {
        count = yield* dispatch().pipe(
          Effect.timeout("3 seconds"),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterrupts(cause),
            (cause) =>
              Effect.gen(function* () {
                metrics.postCommitNotifyFailures.inc();
                yield* logFailureCause(
                  "Post-commit NOTIFY failed; durable outbox retained",
                  cause,
                );
                yield* Effect.sleep("1 second");
                return 0;
              }),
          ),
        );
      } while (count === OUTBOX_BATCH_SIZE);
      const delay = yield* Random.nextIntBetween(
        OUTBOX_POLL_MIN_MS,
        OUTBOX_POLL_MAX_MS,
      );
      yield* wake.await.pipe(Effect.timeoutOption(delay));
    }).pipe(Effect.forever, Effect.forkScoped);
  }),
).pipe(Layer.provide(notifyClientLayer));
