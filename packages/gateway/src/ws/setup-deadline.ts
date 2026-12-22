import { Clock, Effect, Schema } from "effect";

import { SETUP_TIMEOUT_MS } from "../auth/setup-limits";

export class SetupTimedOut extends Schema.TaggedError<SetupTimedOut>()(
  "SetupTimedOut",
  {},
) {}

export const setupDeadline = Effect.map(Clock.currentTimeMillis, (start) => {
  const deadline = start + SETUP_TIMEOUT_MS;
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const remaining = deadline - (yield* Clock.currentTimeMillis);
      if (remaining <= 0) return yield* new SetupTimedOut();
      return yield* effect.pipe(
        Effect.timeoutOrElse({
          duration: remaining,
          orElse: () => new SetupTimedOut(),
        }),
      );
    });
});
export type SetupDeadline = Effect.Success<typeof setupDeadline>;
