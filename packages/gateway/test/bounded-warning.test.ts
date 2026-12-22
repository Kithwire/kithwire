import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { makeBoundedWarning } from "../src/observability/bounded-warning";

it.effect(
  "warns at most once per interval, each warning counting the events since the last",
  () =>
    Effect.gen(function* () {
      const warned: Array<number> = [];
      const warn = yield* makeBoundedWarning("30 seconds");
      const event = warn((events) => Effect.sync(() => warned.push(events)));

      for (let i = 0; i < 5; i++) yield* event;
      assert.deepStrictEqual(warned, [1]);
      yield* TestClock.adjust("29 seconds");
      yield* event;
      assert.deepStrictEqual(warned, [1]);
      yield* TestClock.adjust("1 second");
      yield* event;
      assert.deepStrictEqual(warned, [1, 6]);
      yield* TestClock.adjust("1 hour");
      yield* event;
      assert.deepStrictEqual(warned, [1, 6, 1]);
    }),
);
