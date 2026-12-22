import { Context, Effect, Layer, Queue } from "effect";

// Tells this gateway's delivery worker that deliveries were just recorded or
// that a slot is free, so it need not wait for its poll. One pending wake
// stands for a burst.
export class WebhookWake extends Context.Service<
  WebhookWake,
  {
    readonly signal: Effect.Effect<void>;
    readonly await: Effect.Effect<void>;
  }
>()("@kithwire/gateway/webhooks/WebhookWake") {
  static readonly layer = Layer.effect(
    WebhookWake,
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
