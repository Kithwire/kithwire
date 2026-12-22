import { assert, layer } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { PgListener } from "../src/db/pg-listener";
import { makeStubListener } from "./helpers/stub-listener";
import { servicesLayer } from "../src/gateway-layer";
import { makeReadiness, READINESS_TTL } from "../src/rest/server/readiness";
import { testConfig } from "./helpers/gateway";

// The real pools, and a stub listener whose lane state the test sets. Time is the
// test clock's: a result cached for READINESS_TTL stays cached until the test
// moves the clock.
const readinessWithLanes = Effect.gen(function* () {
  const established = yield* Ref.make(true);
  const listener = PgListener.of({
    ...(yield* makeStubListener).listener,
    established: Ref.get(established),
  });
  const readiness = yield* makeReadiness.pipe(
    Effect.provideService(PgListener, listener),
  );
  return { readiness, established };
});

layer(servicesLayer(testConfig()), {
  timeout: "30 seconds",
})("readiness", (it) => {
  it.effect(
    "reports a lane lost while a successful database check is still cached",
    () =>
      Effect.gen(function* () {
        const { readiness, established } = yield* readinessWithLanes;
        assert.deepStrictEqual(yield* readiness, []);

        yield* Ref.set(established, false);
        assert.deepStrictEqual(yield* readiness, ["listener"]);

        // And the lane's return, as promptly.
        yield* Ref.set(established, true);
        assert.deepStrictEqual(yield* readiness, []);
      }),
  );

  it.effect("still reports a lost lane after the cached check expired", () =>
    Effect.gen(function* () {
      const { readiness, established } = yield* readinessWithLanes;
      assert.deepStrictEqual(yield* readiness, []);
      yield* Ref.set(established, false);
      yield* TestClock.adjust(READINESS_TTL);
      assert.deepStrictEqual(yield* readiness, ["listener"]);
    }),
  );
});
