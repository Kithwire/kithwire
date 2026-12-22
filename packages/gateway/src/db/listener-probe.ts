import { Clock, Effect, Fiber, Option, Schema } from "effect";
import type { GatewayMetrics } from "../observability/metrics";

export interface ListenerProbeOptions {
  intervalMs: number;
  timeoutMs: number;
  hardTimeoutMs: number;
}

export class ListenerProbeTimeout extends Schema.TaggedError<ListenerProbeTimeout>()(
  "ListenerProbeTimeout",
  { timeoutMs: Schema.Number },
) {}

// Two check phases guarantee an intervening poll even when called from check.
// This is an I/O yield, not a timer; all deadlines use the Effect Clock.
export const pollListenerIo = Effect.callback<void>((resume) => {
  let immediate = setImmediate(() => {
    immediate = setImmediate(() => resume(Effect.void));
  });
  return Effect.sync(() => clearImmediate(immediate));
});

export interface ProbeActivity {
  notifications: number;
}

// The query belongs to the connection scope: timing out this wait must never
// cancel it (sql-pg cancellation itself can wait on the same stalled link).
export const awaitProbeAnswer = Effect.fnUntraced(function* <A, E>(
  query: Fiber.Fiber<A, E>,
  options: ListenerProbeOptions,
  activity: ProbeActivity,
  {
    pollIo = pollListenerIo,
    onDelay = Effect.void,
  }: { pollIo?: Effect.Effect<void>; onDelay?: Effect.Effect<void> } = {},
) {
  let unansweredMs = 0;
  let reportedDelay = false;
  let notifications = activity.notifications;
  while (true) {
    const sliceMs = Math.min(
      options.timeoutMs,
      options.hardTimeoutMs - unansweredMs,
    );
    const answer = yield* Fiber.join(query).pipe(Effect.timeoutOption(sliceMs));
    if (Option.isSome(answer)) return answer.value;
    yield* pollIo;
    if (query.pollUnsafe() !== undefined) return yield* Fiber.join(query);
    if (!reportedDelay) {
      yield* onDelay;
      reportedDelay = true;
    }
    if (activity.notifications !== notifications) {
      unansweredMs = 0;
      notifications = activity.notifications;
    } else {
      // Charge one nominal slice even when scheduling was late, so repeated
      // stalls cannot keep a dead lane alive or spend the whole budget at once.
      unansweredMs += sliceMs;
    }
    if (unansweredMs >= options.hardTimeoutMs)
      return yield* new ListenerProbeTimeout({
        timeoutMs: options.hardTimeoutMs,
      });
  }
});

export const observeProbeAnswer = Effect.fnUntraced(function* <A, E>(
  answer: Effect.Effect<A, E>,
  options: ListenerProbeOptions,
  metrics: GatewayMetrics,
) {
  const start = yield* Clock.currentTimeMillis;
  const result = yield* answer;
  const elapsedMs = (yield* Clock.currentTimeMillis) - start;
  metrics.listenerProbeSeconds.observe(elapsedMs / 1000);
  if (elapsedMs >= options.timeoutMs) {
    metrics.listenerSlowProbes.inc();
    yield* Effect.logWarning("Postgres listener probe answered slowly").pipe(
      Effect.annotateLogs({ elapsedMs, timeoutMs: options.timeoutMs }),
    );
  }
  return result;
});
