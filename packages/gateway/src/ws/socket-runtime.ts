import { Cause, Context, Effect, FiberSet, Layer, type Fiber } from "effect";
import { logFailureCause } from "../observability/failure-cause";

// The callback edge captures one context for the whole gateway, never one per socket.
export class SocketRuntime extends Context.Service<
  SocketRuntime,
  {
    run<A, E>(
      effect: Effect.Effect<A, E>,
      annotations?: Readonly<Record<string, unknown>>,
    ): Fiber.Fiber<A, E>;
    readonly size: Effect.Effect<number>;
  }
>()("@kithwire/gateway/ws/SocketRuntime") {
  static readonly layer = Layer.effect(
    SocketRuntime,
    Effect.gen(function* () {
      const fibers = yield* FiberSet.make();
      const run = yield* FiberSet.runtime(fibers)();
      return SocketRuntime.of({
        run: (effect, annotations = {}) =>
          run(
            effect.pipe(
              Effect.tapCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : logFailureCause(
                      "WebSocket background work failed",
                      cause,
                      "Error",
                    ),
              ),
              Effect.annotateLogs(annotations),
            ),
          ),
        size: FiberSet.size(fibers),
      });
    }),
  );
}
