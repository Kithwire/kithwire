import { assert, it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { makeIdleBarrier } from "./helpers/idle";

it.effect("drains nested timer work without advancing a future timer", () => {
  const barrier = makeIdleBarrier(() => 0);
  return Effect.gen(function* () {
    const delivered: string[] = [];
    yield* Effect.forkScoped(
      Effect.sleep(1).pipe(
        Effect.andThen(
          Effect.forkScoped(
            Effect.yieldNow.pipe(
              Effect.andThen(Effect.sync(() => delivered.push("due"))),
            ),
          ),
        ),
      ),
    );
    yield* Effect.forkScoped(
      Effect.sleep(2).pipe(
        Effect.andThen(Effect.sync(() => delivered.push("future"))),
      ),
    );
    yield* TestClock.adjust(1);
    yield* barrier.idle;
    assert.deepStrictEqual(delivered, ["due"]);
    assert.strictEqual(yield* Clock.currentTimeMillis, 1);
    yield* TestClock.adjust(1);
    yield* barrier.idle;
    assert.deepStrictEqual(delivered, ["due", "future"]);
  }).pipe(Effect.provide(barrier.layer));
});

it.effect("drains delivery scheduled after tracked I/O completes", () => {
  let inFlight = 0;
  const barrier = makeIdleBarrier(() => inFlight);
  return Effect.gen(function* () {
    const delivered: string[] = [];
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        inFlight++;
        // An external completion, outside the Effect scheduler/TestClock,
        // just like the real SQL tracked by the delivery fixture's probe.
        yield* Effect.promise(
          () => new Promise<void>((resolve) => setImmediate(resolve)),
        );
        inFlight--;
        yield* Effect.forkScoped(
          Effect.yieldNow.pipe(
            Effect.andThen(Effect.sync(() => delivered.push("frame"))),
          ),
        );
      }),
    );
    yield* barrier.idle;
    assert.deepStrictEqual(delivered, ["frame"]);
  }).pipe(Effect.provide(barrier.layer));
});
