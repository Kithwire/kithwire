import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { GatewayConfig } from "../src/config";
import { Metrics } from "../src/observability/metrics";
import {
  ConnectionAdmission,
  SetupLimitReached,
  SetupRateReached,
} from "../src/ws/connection-admission";
import { testConfig } from "./helpers/gateway";

const BOUND = 2;

const admissionLayer = ConnectionAdmission.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      GatewayConfig.layer(testConfig({ wsMaxConcurrentSetups: BOUND })),
      Metrics.layer,
    ),
  ),
);

// Whether one more setup would be admitted now; the probe's permit is given
// back at once.
const admits = Effect.gen(function* () {
  const { admit } = yield* ConnectionAdmission;
  const exit = yield* Effect.exit(Effect.scoped(admit));
  return Exit.isSuccess(exit);
});

// A setup holding a permit in a scope of its own, until the scope closes.
const holdPermit = Effect.gen(function* () {
  const { admit } = yield* ConnectionAdmission;
  const scope = yield* Scope.make();
  const established = yield* admit.pipe(Scope.provide(scope));
  return { established, scope };
});

describe("ConnectionAdmission", () => {
  it.effect("admits up to the bound and refuses the next setup at once", () =>
    Effect.gen(function* () {
      const { admit } = yield* ConnectionAdmission;
      yield* holdPermit;
      yield* holdPermit;
      const refused = yield* Effect.flip(Effect.scoped(admit));
      assert.instanceOf(refused, SetupLimitReached);
    }).pipe(Effect.provide(admissionLayer)),
  );

  it.effect(
    "takes a permit back once the connection is established, only once",
    () =>
      Effect.gen(function* () {
        const first = yield* holdPermit;
        yield* holdPermit;
        yield* first.established;
        yield* first.established;
        yield* Scope.close(first.scope, Exit.void);
        assert.isTrue(yield* admits);
        yield* holdPermit;
        assert.isFalse(yield* admits);
      }).pipe(Effect.provide(admissionLayer)),
  );

  it.effect("takes a permit back when its setup's scope closes", () =>
    Effect.gen(function* () {
      const first = yield* holdPermit;
      yield* holdPermit;
      assert.isFalse(yield* admits);
      yield* Scope.close(first.scope, Exit.void);
      assert.isTrue(yield* admits);
    }).pipe(Effect.provide(admissionLayer)),
  );

  it.effect("takes the permits of failed and interrupted setups back", () =>
    Effect.gen(function* () {
      const { admit } = yield* ConnectionAdmission;
      const failed = yield* Effect.exit(
        Effect.scoped(
          admit.pipe(Effect.andThen(Effect.die(new Error("setup failed")))),
        ),
      );
      assert.isTrue(Exit.isFailure(failed));

      const holding = yield* Deferred.make<void>();
      const interrupted = yield* Effect.forkChild(
        Effect.scoped(
          admit.pipe(
            Effect.andThen(Deferred.succeed(holding, undefined)),
            Effect.andThen(Effect.never),
          ),
        ),
      );
      yield* Deferred.await(holding);
      yield* holdPermit;
      assert.isFalse(yield* admits);
      yield* Fiber.interrupt(interrupted);
      assert.isTrue(yield* admits);
    }).pipe(Effect.provide(admissionLayer)),
  );
});

describe("setup rate admission", () => {
  const rateLayer = ConnectionAdmission.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        GatewayConfig.layer(
          testConfig({ wsMaxSetupsPerSecond: 2, wsMaxConcurrentSetups: 1 }),
        ),
        Metrics.layer,
      ),
    ),
  );

  it.effect("bounds short completed setups too, then refills with time", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* admits);
      assert.isTrue(yield* admits);
      const { admit } = yield* ConnectionAdmission;
      assert.instanceOf(
        yield* Effect.flip(Effect.scoped(admit)),
        SetupRateReached,
      );
      yield* TestClock.adjust(499);
      assert.isFalse(yield* admits);
      yield* TestClock.adjust(1);
      assert.isTrue(yield* admits);
      assert.isFalse(yield* admits);
      yield* TestClock.adjust(1000);
      assert.isTrue(yield* admits);
      assert.isTrue(yield* admits);
      assert.isFalse(yield* admits);
    }).pipe(Effect.provide(rateLayer)),
  );
  it.effect(
    "does not spend rate budget when the concurrency bound refuses a setup",
    () =>
      Effect.gen(function* () {
        const { admit } = yield* ConnectionAdmission;
        const held = yield* holdPermit;
        assert.instanceOf(
          yield* Effect.flip(Effect.scoped(admit)),
          SetupLimitReached,
        );
        yield* held.established;
        yield* Scope.close(held.scope, Exit.void);
        assert.isTrue(yield* admits);
        assert.instanceOf(
          yield* Effect.flip(Effect.scoped(admit)),
          SetupRateReached,
        );
      }).pipe(Effect.provide(rateLayer)),
  );

  it.effect(
    "caps an idle burst at 32 even when the refill rate is higher",
    () =>
      Effect.gen(function* () {
        for (let i = 0; i < 32; i++) assert.isTrue(yield* admits);
        assert.isFalse(yield* admits);
        yield* TestClock.adjust(10);
        for (let i = 0; i < 3; i++) assert.isTrue(yield* admits);
        assert.isFalse(yield* admits);
      }).pipe(
        Effect.provide(
          ConnectionAdmission.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                GatewayConfig.layer(testConfig({ wsMaxSetupsPerSecond: 300 })),
                Metrics.layer,
              ),
            ),
          ),
        ),
      ),
  );
});
