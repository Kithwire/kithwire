import { assert, it } from "@effect/vitest";
import { Clock, Deferred, Duration, Effect, Fiber, Logger } from "effect";
import { TestClock } from "effect/testing";
import { awaitProbeAnswer, observeProbeAnswer } from "../src/db/listener-probe";
import { GatewayMetrics } from "../src/observability/metrics";

const OPTIONS = { intervalMs: 30_000, timeoutMs: 2000, hardTimeoutMs: 20_000 };
const idle = { notifications: 0 };

it.effect(
  "accepts an answer already ready when a late timer yields to I/O",
  () =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<string>();
      const query = yield* Effect.forkScoped(Deferred.await(answer));
      const clock = yield* Clock.Clock;
      const waiting = yield* Effect.forkScoped(
        awaitProbeAnswer(query, { ...OPTIONS, hardTimeoutMs: 2000 }, idle, {
          pollIo: Deferred.succeed(answer, "alive").pipe(
            Effect.andThen(Fiber.join(query)),
            Effect.asVoid,
          ),
        }).pipe(
          Effect.provideService(Clock.Clock, {
            ...clock,
            sleep: (duration) =>
              clock.sleep(Duration.sum(duration, Duration.millis(30_000))),
          }),
        ),
      );
      yield* TestClock.adjust(32_000);
      assert.strictEqual(yield* Fiber.join(waiting), "alive");
    }),
);

for (const hardTimeoutMs of [20_000, 21_000]) {
  it.effect(
    `loses a dead lane after ceil(hard/soft) late slices with a ${hardTimeoutMs} ms budget`,
    () =>
      Effect.gen(function* () {
        const query = yield* Effect.forkScoped(Effect.never);
        const clock = yield* Clock.Clock;
        const delayMs = 600;
        const slices = Math.ceil(hardTimeoutMs / OPTIONS.timeoutMs);
        const waiting = yield* Effect.forkScoped(
          awaitProbeAnswer(query, { ...OPTIONS, hardTimeoutMs }, idle, {
            pollIo: Effect.void,
          }).pipe(
            Effect.provideService(Clock.Clock, {
              ...clock,
              sleep: (duration) =>
                clock.sleep(Duration.sum(duration, Duration.millis(delayMs))),
            }),
          ),
        );
        yield* TestClock.adjust(hardTimeoutMs + slices * delayMs - 1);
        assert.isUndefined(waiting.pollUnsafe());
        yield* TestClock.adjust(1);
        assert.isDefined(waiting.pollUnsafe());
        const error = yield* Fiber.join(waiting).pipe(Effect.flip);
        assert.strictEqual(error._tag, "ListenerProbeTimeout");
        assert.strictEqual(error.timeoutMs, hardTimeoutMs);
        assert.isUndefined(query.pollUnsafe());
      }),
  );
}

it.effect(
  "logs and measures a slow answer within the hard bound without losing the lane",
  () =>
    Effect.gen(function* () {
      const metrics = new GatewayMetrics();
      const logs: Array<{
        level: string;
        annotations: Record<string, unknown>;
      }> = [];
      const query = yield* Effect.forkScoped(
        Effect.sleep(10_000).pipe(Effect.as("alive")),
      );
      const waiting = yield* Effect.forkScoped(
        observeProbeAnswer(
          awaitProbeAnswer(query, OPTIONS, idle, { pollIo: Effect.void }),
          OPTIONS,
          metrics,
        ).pipe(
          Effect.provide(
            Logger.layer([
              Logger.map(Logger.formatStructured, (entry) => logs.push(entry)),
            ]),
          ),
        ),
      );
      yield* TestClock.adjust(10_000);
      assert.strictEqual(yield* Fiber.join(waiting), "alive");
      assert.strictEqual(
        (yield* Effect.promise(() => metrics.listenerSlowProbes.get()))
          .values[0]?.value,
        1,
      );
      const histogram = yield* Effect.promise(() =>
        metrics.listenerProbeSeconds.get(),
      );
      assert.strictEqual(
        histogram.values.find((v) => v.metricName?.endsWith("_sum"))?.value,
        10,
      );
      assert.strictEqual(logs.length, 1);
      assert.strictEqual(logs[0]?.level, "WARN");
      assert.strictEqual(logs[0]?.annotations["elapsedMs"], 10_000);
    }),
);

it.effect("loses a lane with no answer at the hard bound", () =>
  Effect.gen(function* () {
    const query = yield* Effect.forkScoped(Effect.never);
    const waiting = yield* Effect.forkScoped(
      awaitProbeAnswer(query, OPTIONS, idle, { pollIo: Effect.void }),
    );
    yield* TestClock.adjust(19_999);
    assert.isUndefined(waiting.pollUnsafe());
    yield* TestClock.adjust(1);
    const error = yield* Fiber.join(waiting).pipe(Effect.flip);
    assert.strictEqual(error._tag, "ListenerProbeTimeout");
    assert.isUndefined(query.pollUnsafe());
  }),
);

it.effect(
  "propagates a connection error immediately without waiting for a deadline",
  () =>
    Effect.gen(function* () {
      const failure = new Error("connection closed");
      const answer = yield* Deferred.make<never, Error>();
      const query = yield* Effect.forkScoped(Deferred.await(answer));
      const waiting = yield* Effect.forkScoped(
        awaitProbeAnswer(query, OPTIONS, idle),
      );
      yield* Deferred.fail(answer, failure);
      assert.strictEqual(yield* Fiber.join(waiting).pipe(Effect.flip), failure);
      assert.strictEqual(yield* Clock.currentTimeMillis, 0);
    }),
);

it.effect("keeps waiting when notifications prove the link is alive", () =>
  Effect.gen(function* () {
    const answer = yield* Deferred.make<string>();
    const query = yield* Effect.forkScoped(Deferred.await(answer));
    const activity = { notifications: 0 };
    const waiting = yield* Effect.forkScoped(
      awaitProbeAnswer(query, OPTIONS, activity, { pollIo: Effect.void }),
    );
    yield* TestClock.adjust(18_000);
    activity.notifications++;
    yield* TestClock.adjust(4000);
    assert.isUndefined(waiting.pollUnsafe());
    yield* Deferred.succeed(answer, "alive");
    assert.strictEqual(yield* Fiber.join(waiting), "alive");
  }),
);
