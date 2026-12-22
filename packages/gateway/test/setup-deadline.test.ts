import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { setupDeadline } from "../src/ws/setup-deadline";

it.effect(
  "authentication, upgrade and registration share one setup deadline",
  () =>
    Effect.gen(function* () {
      const bound = yield* setupDeadline;
      yield* TestClock.adjust("20 seconds");
      assert.strictEqual(
        yield* bound(Effect.succeed("authenticated")),
        "authenticated",
      );
      const entered = yield* Deferred.make<void>();
      const setup = yield* Effect.forkChild(
        bound(
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Effect.never),
          ),
        ).pipe(Effect.flip),
      );
      yield* Deferred.await(entered);
      yield* TestClock.adjust("10 seconds");
      assert.strictEqual((yield* Fiber.join(setup))._tag, "SetupTimedOut");
      assert.strictEqual(
        (yield* Effect.flip(bound(Effect.succeed("late registration"))))._tag,
        "SetupTimedOut",
      );
    }),
);
