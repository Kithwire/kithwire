import { Context, Effect, Latch, Layer, Schema } from "effect";
import { GatewayConfig } from "../config";

export class ConnectionLimitReached extends Schema.TaggedError<ConnectionLimitReached>()(
  "ConnectionLimitReached",
  {},
) {}

// Once the gateway has begun to shut down, no connection is admitted.
export class ServerStopping extends Schema.TaggedError<ServerStopping>()(
  "ServerStopping",
  {},
) {}

// Atomically reserves an application-scoped user slot before upgrade. The
// returned idempotent release is transferred to the record and runs first on close.
export class ConnectionSlots extends Context.Service<
  ConnectionSlots,
  {
    take(
      identity: string,
    ): Effect.Effect<() => void, ConnectionLimitReached | ServerStopping>;
    // From now on `take` fails with ServerStopping.
    readonly stopAdmitting: Effect.Effect<void>;
    // Ends when every slot has been given back.
    readonly awaitReleased: Effect.Effect<void>;
  }
>()("@kithwire/gateway/ws/ConnectionSlots") {
  static readonly layer = Layer.effect(
    ConnectionSlots,
    Effect.gen(function* () {
      const { wsMaxConnectionsPerUser } = yield* GatewayConfig;
      const held = new Map<string, number>();
      // Open while no slot is held.
      const idle = yield* Latch.make(true);
      let admitting = true;

      // One synchronous step, so the check and the increment are atomic.
      const take = (identity: string) =>
        Effect.suspend(
          (): Effect.Effect<
            () => void,
            ConnectionLimitReached | ServerStopping
          > => {
            if (!admitting) return Effect.fail(new ServerStopping());
            const count = held.get(identity) ?? 0;
            if (count >= wsMaxConnectionsPerUser) {
              return Effect.fail(new ConnectionLimitReached());
            }
            held.set(identity, count + 1);
            idle.closeUnsafe();
            let active = true;
            return Effect.succeed(() => {
              if (!active) return;
              active = false;
              give(identity);
            });
          },
        );

      const give = (identity: string) => {
        const count = held.get(identity) ?? 0;
        if (count <= 1) held.delete(identity);
        else held.set(identity, count - 1);
        if (held.size === 0) idle.openUnsafe();
      };

      const stopAdmitting = Effect.sync(() => {
        admitting = false;
      });

      return ConnectionSlots.of({
        take,
        stopAdmitting,
        awaitReleased: idle.await,
      });
    }),
  );
}
