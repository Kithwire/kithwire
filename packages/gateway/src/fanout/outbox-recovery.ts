import { Cause, Clock, Effect, Layer, Schema } from "effect";
import { ReadDatabase } from "../db/postgres-client";
import { logFailureCause } from "../observability/failure-cause";
import { Metrics } from "../observability/metrics";
import { Connections } from "../ws/connections";

export const OUTBOX_RECOVERY_MS = 5000;
export const OUTBOX_RECOVERY_POLL_MS = 1000;
export const OUTBOX_OBSERVATION_LIMIT = 10000;
const FAILURE_LOG_INTERVAL_MS = 30000;
const Pending = Schema.Array(
  Schema.Struct({ id: Schema.Number, channel_id: Schema.String }),
);

// Rotate bounded cohorts instead of retaining an unbounded outage backlog.
// A cursor selects observations, never dispatch eligibility.
export const makeOutboxRecovery = Effect.gen(function* () {
  const sql = yield* ReadDatabase;
  const connections = yield* Connections;
  const metrics = yield* Metrics;
  const observed = new Map<number, number>();
  let cursor = 0;
  let lastFailureLog = -Infinity;
  const check = Effect.fn("MessageOutbox.checkProgress")(function* () {
    const rows = yield* observed.size === 0
      ? sql`SELECT id, channel_id::text FROM message_outbox WHERE id > ${cursor}
          ORDER BY id LIMIT ${OUTBOX_OBSERVATION_LIMIT}`
      : sql`SELECT id, channel_id::text FROM message_outbox WHERE id IN ${sql.in([...observed.keys()])}`;
    const pending = yield* Schema.decodeUnknownEffect(Pending)(rows);
    metrics.outboxProgressChecks.inc();
    const now = yield* Clock.currentTimeMillis;
    const channels = new Set<string>();
    const present = new Set(pending.map((row) => row.id));
    for (const id of [...observed.keys()].filter((id) => !present.has(id)))
      observed.delete(id);
    for (const row of pending) {
      const firstSeen = observed.get(row.id);
      if (firstSeen === undefined) observed.set(row.id, now);
      else if (now - firstSeen >= OUTBOX_RECOVERY_MS) {
        channels.add(row.channel_id);
        observed.delete(row.id);
      }
      cursor = Math.max(cursor, row.id);
    }
    if (pending.length === 0) cursor = 0;
    yield* Effect.forEach(
      channels,
      (channel) => connections.requestChannelSync(channel),
      { discard: true },
    );
  });
  return Effect.fn("MessageOutbox.recover")(() =>
    check().pipe(
      Effect.timeout("2 seconds"),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterrupts(cause),
        (cause) =>
          Effect.gen(function* () {
            observed.clear();
            cursor = 0;
            metrics.outboxProgressFailures.inc();
            const now = yield* Clock.currentTimeMillis;
            if (now - lastFailureLog < FAILURE_LOG_INTERVAL_MS) return;
            lastFailureLog = now;
            yield* logFailureCause(
              "Cannot verify message notification progress; durable outbox retained",
              cause,
            );
          }),
      ),
    ),
  );
});

export const outboxRecoveryLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const recover = yield* makeOutboxRecovery;
    yield* recover().pipe(
      Effect.andThen(Effect.sleep(OUTBOX_RECOVERY_POLL_MS)),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
