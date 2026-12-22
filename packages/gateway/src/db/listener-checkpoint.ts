import { Effect, Schema } from "effect";

const Checkpoint = Schema.Struct({
  databaseTime: Schema.String,
  oldestTransaction: Schema.String,
});
export type ListenerCheckpoint = typeof Checkpoint.Type;

// xmin includes transactions that started before the checkpoint but may
// commit after it. A timestamp alone cannot safely exclude those changes.
export const checkpointQuery = `SELECT clock_timestamp()::text AS "databaseTime",
  pg_snapshot_xmin(pg_current_snapshot())::text AS "oldestTransaction"`;

export const decodeCheckpoint = Effect.fnUntraced(function* (rows: unknown) {
  const [checkpoint] = yield* Schema.decodeUnknownEffect(
    Schema.Tuple([Checkpoint]),
  )(rows);
  return checkpoint;
});
