import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import { Deferred, Effect, Exit, Fiber } from "effect";
import fc from "fast-check";
import { expect, it } from "vitest";
import { GenerationCache } from "../src/auth/generation-cache";

const keys = fc.constantFrom("a", "b", "c", "d");
const command = fc.record({
  operation: fc.constantFrom("get", "invalidate", "clear"),
  key: keys,
  value: fc.integer({ min: 0, max: 10 }),
});
type Command = typeof command extends fc.Arbitrary<infer A> ? A : never;

class CacheModel {
  readonly cache = new GenerationCache<number>(3, (value) => value > 0);
  private readonly entries = new Map<string, number>();
  private readonly versions = new Map<string, number>();
  private epoch = 0;

  capture(key: string) {
    const version = this.versions.get(key);
    const epoch = this.epoch;
    return () => this.versions.get(key) === version && this.epoch === epoch;
  }

  remember(key: string, value: number) {
    if (value <= 0) return;
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > 3)
      this.entries.delete(this.entries.keys().next().value!);
  }

  step({ operation, key, value }: Command) {
    if (operation === "clear") {
      this.cache.clear();
      this.entries.clear();
      this.epoch++;
    } else if (operation === "invalidate") {
      this.cache.invalidate(key);
      this.entries.delete(key);
      this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
    } else {
      const expected = this.entries.get(key) ?? value;
      expect(Effect.runSync(this.cache.get(key, Effect.succeed(value)))).toBe(
        expected,
      );
      this.remember(key, expected);
    }
  }
}

it(
  "matches an LRU model while reads suspend across invalidations, clears and other reads",
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(command, { maxLength: 40 }),
        keys,
        fc.integer({ min: 0, max: 10 }),
        fc.array(command, { maxLength: 40 }),
        async (before, key, value, during) => {
          const model = new CacheModel();
          for (const step of before) model.step(step);
          model.step({ operation: "invalidate", key, value: 0 });
          const current = model.capture(key);
          await Effect.runPromise(
            Effect.scoped(
              Effect.gen(function* () {
                const started = yield* Deferred.make<void>();
                const release = yield* Deferred.make<void>();
                const pending = yield* Effect.forkChild(
                  model.cache
                    .get(
                      key,
                      Deferred.succeed(started, undefined).pipe(
                        Effect.andThen(Deferred.await(release)),
                        Effect.as(value),
                      ),
                    )
                    .pipe(Effect.exit),
                );
                yield* Deferred.await(started);
                for (const step of during) model.step(step);
                yield* Deferred.succeed(release, undefined);
                const result = yield* Fiber.join(pending);
                expect(Exit.isSuccess(result)).toBe(current());
                if (Exit.isSuccess(result)) {
                  expect(result.value).toBe(value);
                  model.remember(key, value);
                }
                // Observe every retained value after publication or rejection of the suspended read.
                for (const other of ["a", "b", "c", "d"] as const)
                  model.step({ operation: "get", key: other, value: 9 });
              }),
            ),
          );
        },
      ),
      fuzzParameters(200),
    );
  },
  fuzzTimeout(),
);
