import { Clock, Duration, Effect } from "effect";

// At most one warning per `interval` for a stream of like events, each
// warning carrying how many events it stands for: the first event warns at
// once, and the events after it are counted into the next warning, written
// by the first event after the interval has passed.
export const makeBoundedWarning = (interval: Duration.Input) =>
  Effect.sync(() => {
    const intervalMs = Duration.toMillis(interval);
    let lastWarnedAt: number | undefined;
    let unreported = 0;
    return Effect.fnUntraced(function* (
      warn: (events: number) => Effect.Effect<void>,
    ) {
      unreported++;
      const now = yield* Clock.currentTimeMillis;
      if (lastWarnedAt !== undefined && now - lastWarnedAt < intervalMs) return;
      const events = unreported;
      lastWarnedAt = now;
      unreported = 0;
      yield* warn(events);
    });
  });
