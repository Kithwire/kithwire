import { Context, Effect, Layer, Queue } from "effect";

// One pending wake coalesces a burst, including commits during a drain.
export class OutboxWake extends Context.Service<
  OutboxWake,
  {
    readonly signal: Effect.Effect<void>;
    readonly await: Effect.Effect<void>;
  }
>()("@kithwire/gateway/fanout/OutboxWake") {
  static readonly layer = Layer.effect(
    OutboxWake,
    Effect.gen(function* () {
      const queue = yield* Queue.make<void>({
        capacity: 1,
        strategy: "dropping",
      });
      return {
        signal: Queue.offer(queue, undefined).pipe(Effect.asVoid),
        await: Queue.take(queue),
      };
    }),
  );
}
