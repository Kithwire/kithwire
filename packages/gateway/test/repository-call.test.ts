import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import {
  REPOSITORY_CALL_TIMEOUT,
  repositoryCall,
} from "../src/db/repository-call";
import { GatewayMetrics } from "../src/observability/metrics";

describe("repository calls", () => {
  // Found by the chaos frame fuzzer (test/fuzz/frames-chaos.nightly.fuzz.test.ts):
  // after the Postgres link froze, every pooled connection held a query for
  // ever, so the gateway served nothing and could not stop.
  it.effect(
    "die once a call outlives the timeout, freeing its connection",
    () =>
      Effect.gen(function* () {
        const call = repositoryCall(new GatewayMetrics());
        const fiber = yield* Effect.forkChild(call(Effect.never));
        yield* TestClock.adjust(REPOSITORY_CALL_TIMEOUT);
        const exit = yield* Fiber.await(fiber);
        assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause));
      }),
  );

  // Its wait for a pooled connection included, a call is timed by the
  // fiber's clock however it ends.
  it.effect("records every call's duration, failed ones included", () =>
    Effect.gen(function* () {
      const metrics = new GatewayMetrics();
      const call = repositoryCall(metrics);
      const failing = Effect.sleep("2 seconds").pipe(
        Effect.andThen(Effect.fail("declared failure")),
      );
      const fiber = yield* Effect.forkChild(
        Effect.all([
          call(Effect.sleep("1 second")),
          Effect.exit(call(failing)),
        ]),
      );
      yield* TestClock.adjust("3 seconds");
      yield* Fiber.join(fiber);
      const recorded = yield* Effect.promise(() =>
        metrics.dbQuerySeconds.get(),
      );
      const value = (name: string) =>
        recorded.values.find((v) => v.metricName === name)?.value;
      assert.strictEqual(value("kithwire_db_query_seconds_count"), 2);
      assert.strictEqual(value("kithwire_db_query_seconds_sum"), 3);
    }),
  );
});
