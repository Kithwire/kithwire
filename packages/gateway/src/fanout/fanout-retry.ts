import { Cause, Duration, Effect, Schedule } from "effect";
import { logFailureCause } from "../observability/failure-cause";

export interface FanoutRetryOptions {
  // Attempts after the first.
  readonly retries: number;
  // The wait before the first retry; it doubles (jittered) for each next one.
  readonly initialDelayMs: number;
}

// Four retries over about 7.5 s: longer than a brief stall of the pool, short
// enough that a recipient told to resync is not left waiting much longer.
export const DEFAULT_FANOUT_RETRY: FanoutRetryOptions = {
  retries: 4,
  initialDelayMs: 500,
};

// Runs a fan-out again after a failure (all of them are defects, such as a
// repository call that timed out) with bounded, jittered backoff; once the
// retries are spent, `giveUp` runs instead. Interruption is not retried.
export const retryFanout =
  ({ retries, initialDelayMs }: FanoutRetryOptions) =>
  <A, B>(fanout: Effect.Effect<A>, giveUp: Effect.Effect<B>) =>
    fanout.pipe(
      Effect.catchDefect((defect) => Effect.fail(defect)),
      Effect.tapError((defect) =>
        logFailureCause(
          "Fan-out of a NOTIFY failed; retrying",
          Cause.die(defect),
        ),
      ),
      Effect.retryOrElse(
        Schedule.max([
          Schedule.exponential(Duration.millis(initialDelayMs)),
          Schedule.recurs(retries),
        ]).pipe(Schedule.jittered),
        () => giveUp,
      ),
    );
