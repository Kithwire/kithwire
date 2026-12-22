import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { GenerationCache } from "../src/auth/generation-cache";

it.effect(
  "reuses a warm generation and reads again after invalidation or flush",
  () =>
    Effect.gen(function* () {
      const cache = new GenerationCache<number>(2);
      assert.strictEqual(yield* cache.get("a", Effect.succeed(1)), 1);
      assert.strictEqual(yield* cache.get("a", Effect.succeed(2)), 1);
      cache.invalidate("a");
      assert.strictEqual(yield* cache.get("a", Effect.succeed(2)), 2);
      cache.clear();
      assert.strictEqual(yield* cache.get("a", Effect.succeed(3)), 3);
    }),
);

it.effect(
  "fails closed when invalidation races a miss and never serves its stale value",
  () =>
    Effect.gen(function* () {
      const cache = new GenerationCache<number>(2);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const read = yield* Effect.forkChild(
        cache
          .get(
            "a",
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return 1;
            }),
          )
          .pipe(Effect.exit),
      );
      yield* Deferred.await(started);
      cache.invalidate("a");
      assert.strictEqual(yield* cache.get("a", Effect.succeed(2)), 2);
      yield* Deferred.succeed(release, undefined);
      assert.isTrue(Exit.isFailure(yield* Fiber.join(read)));
      assert.strictEqual(yield* cache.get("a", Effect.succeed(3)), 2);
    }),
);

it.effect(
  "evicts by recency without denying and does not retain oversized values",
  () =>
    Effect.gen(function* () {
      const cache = new GenerationCache<number>(2, (value) => value < 10);
      yield* cache.get("a", Effect.succeed(1));
      yield* cache.get("b", Effect.succeed(2));
      yield* cache.get("a", Effect.succeed(3));
      yield* cache.get("c", Effect.succeed(4));
      assert.strictEqual(yield* cache.get("a", Effect.succeed(5)), 1);
      assert.strictEqual(yield* cache.get("b", Effect.succeed(6)), 6);
      assert.strictEqual(yield* cache.get("big", Effect.succeed(10)), 10);
      assert.strictEqual(yield* cache.get("big", Effect.succeed(11)), 11);
    }),
);

it.effect("a failed miss is never replaced by fabricated authority", () =>
  Effect.gen(function* () {
    const cache = new GenerationCache<number>(2);
    assert.isTrue(
      Exit.isFailure(
        yield* Effect.exit(cache.get("a", Effect.die("unavailable"))),
      ),
    );
    assert.strictEqual(yield* cache.get("a", Effect.succeed(2)), 2);
  }),
);

it.effect("unrelated invalidations leave an in-flight read usable", () =>
  Effect.gen(function* () {
    const cache = new GenerationCache<number>(2);
    const value = yield* cache.get(
      "a",
      Effect.sync(() => {
        cache.invalidate("b");
        return 7;
      }),
    );
    assert.strictEqual(value, 7);
    assert.strictEqual(yield* cache.get("a", Effect.succeed(8)), 7);
  }),
);

it.effect(
  "negative, failed and raced misses cannot evict positive entries",
  () =>
    Effect.gen(function* () {
      const cache = new GenerationCache<number>(2, (value) => value > 0);
      yield* cache.get("a", Effect.succeed(1));
      yield* cache.get("b", Effect.succeed(2));
      for (let n = 0; n < 10; n++) {
        yield* cache.get(`missing-${n}`, Effect.succeed(0));
        yield* Effect.exit(
          cache.get(`failed-${n}`, Effect.die("database unavailable")),
        );
        yield* Effect.exit(
          cache.get(
            `raced-${n}`,
            Effect.sync(() => {
              cache.invalidate(`raced-${n}`);
              return 3;
            }),
          ),
        );
      }
      assert.strictEqual(yield* cache.get("a", Effect.succeed(10)), 1);
      assert.strictEqual(yield* cache.get("b", Effect.succeed(20)), 2);
    }),
);

it.effect(
  "eviction preserves a live fence but invalidation and clear still fence evicted reads",
  () =>
    Effect.gen(function* () {
      const cache = new GenerationCache<number>(1);
      yield* cache.get("a", Effect.succeed(1));
      const current = cache.capture("a");
      yield* cache.get("b", Effect.succeed(2));
      assert.isTrue(current());
      cache.invalidate("a");
      assert.isFalse(current());
      const next = cache.capture("a");
      cache.clear();
      assert.isFalse(next());
    }),
);

it.effect(
  "evicts least recently used values until the member budget fits",
  () =>
    Effect.gen(function* () {
      const cache = new GenerationCache<number>(10, () => true, {
        capacity: 5,
        weight: (value) => value,
      });
      yield* cache.get("a", Effect.succeed(2));
      yield* cache.get("b", Effect.succeed(2));
      yield* cache.get("a", Effect.succeed(1));
      yield* cache.get("c", Effect.succeed(3));
      assert.strictEqual(yield* cache.get("a", Effect.succeed(1)), 2);
      assert.strictEqual(yield* cache.get("c", Effect.succeed(1)), 3);
      assert.strictEqual(yield* cache.get("b", Effect.succeed(1)), 1);
      // An entry larger than the entire budget must not displace useful entries.
      yield* cache.get("huge", Effect.succeed(6));
      assert.strictEqual(yield* cache.get("c", Effect.succeed(1)), 3);
      assert.strictEqual(yield* cache.get("huge", Effect.succeed(7)), 7);
      cache.invalidate("c");
      yield* cache.get("d", Effect.succeed(4));
      assert.strictEqual(yield* cache.get("b", Effect.succeed(2)), 1);
      cache.clear();
      yield* cache.get("e", Effect.succeed(5));
      assert.strictEqual(yield* cache.get("e", Effect.succeed(1)), 5);
    }),
);
