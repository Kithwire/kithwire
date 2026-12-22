import { Clock, Context, Effect, Layer, Schema, type Scope } from "effect";
import { GcraLimiter } from "../rate-limit/limiter";
import { GatewayConfig } from "../config";
import { Metrics } from "../observability/metrics";

export class SetupLimitReached extends Schema.TaggedError<SetupLimitReached>()(
  "SetupLimitReached",
  {},
) {}

export class SetupRateReached extends Schema.TaggedError<SetupRateReached>()(
  "SetupRateReached",
  {},
) {}

// A whole second's budget arriving at once stalls the loop even below the
// sustainable rate. S1 measures a burst of 32 with the configured refill rate.
const MAX_SETUP_BURST = 32;

// Short CPU-bound setups seldom hit the concurrency bound. The rate budget
// sheds that load; concurrency still bounds setups waiting on slow SQL.
export class ConnectionAdmission extends Context.Service<
  ConnectionAdmission,
  {
    // Takes a setup permit for the rest of the caller's scope, or fails at
    // once. The effect it returns gives the permit back earlier, when the
    // connection is established; giving it back again does nothing.
    readonly admit: Effect.Effect<
      Effect.Effect<void>,
      SetupLimitReached | SetupRateReached,
      Scope.Scope
    >;
  }
>()("@kithwire/gateway/ws/ConnectionAdmission") {
  static readonly layer = Layer.effect(
    ConnectionAdmission,
    Effect.gen(function* () {
      const { wsMaxConcurrentSetups, wsMaxSetupsPerSecond } =
        yield* GatewayConfig;
      const metrics = yield* Metrics;
      const rate = new GcraLimiter(
        wsMaxSetupsPerSecond,
        1000,
        Math.min(MAX_SETUP_BURST, wsMaxSetupsPerSecond),
      );
      let inSetup = 0;
      metrics.registerGauge({
        name: "kithwire_ws_connection_setups",
        help: "WebSocket connections being set up (WS_MAX_CONCURRENT_SETUPS bounds it)",
        read: () => inSetup,
      });

      // One synchronous step, so the check and the increment are atomic.
      const take = Effect.flatMap(
        Clock.currentTimeMillis,
        (
          now,
        ): Effect.Effect<
          Effect.Effect<void>,
          SetupLimitReached | SetupRateReached
        > => {
          if (inSetup >= wsMaxConcurrentSetups) {
            return Effect.fail(new SetupLimitReached());
          }
          if (!rate.allow("setup", now)) {
            return Effect.fail(new SetupRateReached());
          }
          inSetup++;
          let held = true;
          return Effect.succeed(
            Effect.sync(() => {
              if (!held) return;
              held = false;
              inSetup--;
            }),
          );
        },
      );

      return ConnectionAdmission.of({
        admit: Effect.acquireRelease(take, (giveBack) => giveBack),
      });
    }),
  );
}
