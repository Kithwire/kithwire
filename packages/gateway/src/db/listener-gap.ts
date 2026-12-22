import { NOTIFICATION_OVERLAP } from "./notification-overlap";
import { Cause, Effect, Fiber, Schema } from "effect";
import type { MissedNotifications } from "./listener-feeds";
import { logFailureCause } from "../observability/failure-cause";
import type { ListenerCheckpoint } from "./listener-checkpoint";
import type { Session } from "./listener-session";

export const listenerGapQuery = `SELECT channel_id::text FROM channel_dispatch_watermarks
  WHERE message_notify_topic(channel_id) = ANY($1::text[])
    AND (dispatched_at >= $2::timestamptz - interval '${NOTIFICATION_OVERLAP}'
      OR dispatch_xid >= $3::xid8)
  UNION SELECT channel_id::text FROM message_outbox
    WHERE message_notify_topic(channel_id) = ANY($1::text[])`;

const GAP_READ_BOUND = "10 seconds";

const wholeShards = (topics: ReadonlyArray<string>): MissedNotifications => ({
  topics: new Set(topics),
  channels: new Set(),
  memberships: [],
});

// Runs in the session's scope, so a timed-out waiter never cancels the query
// natively on a stalled link.
export const pinnedRead = (
  session: Session,
  query: string,
  parameters: ReadonlyArray<unknown>,
) =>
  Effect.forkIn(session.pinned.query(query, parameters), session.scope).pipe(
    Effect.flatMap((fiber) =>
      Fiber.join(fiber).pipe(Effect.timeout(GAP_READ_BOUND)),
    ),
    Effect.map((result) => result.rows),
  );

// Every topic is confirmed before the query; watermarks retain channel precision.
export const messageGapRecovery = Effect.fn("ListenerGap.recovery")(
  function* (
    session: Session,
    topics: ReadonlyArray<string>,
    checkpoint: ListenerCheckpoint | undefined,
  ) {
    if (topics.length === 0 || checkpoint === undefined)
      return wholeShards(topics);
    const rows = yield* pinnedRead(session, listenerGapQuery, [
      topics,
      checkpoint.databaseTime,
      checkpoint.oldestTransaction,
    ]);
    const changes = yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ channel_id: Schema.String })),
    )(rows);
    return {
      topics: new Set<string>(),
      channels: new Set(changes.map((row) => row.channel_id)),
      memberships: [],
    };
  },
  (effect, _session, topics) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : logFailureCause(
              "LISTEN gap check failed; resyncing lane shards",
              cause,
            ).pipe(Effect.as(wholeShards(topics))),
      ),
    ),
);
