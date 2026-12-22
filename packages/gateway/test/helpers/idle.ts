import { Effect, type Fiber, Layer, Scheduler } from "effect";

const IDLE_DEADLINE_MS = 2000;

// Keep Effect's normal dispatchers, but retain their runnable work so tests
// can drain it to completion instead of guessing how many yields it needs.
class DrainableScheduler implements Scheduler.Scheduler {
  private readonly scheduler = new Scheduler.MixedScheduler();
  readonly executionMode = this.scheduler.executionMode;

  shouldYield(fiber: Fiber.Fiber<unknown, unknown>) {
    return this.scheduler.shouldYield(fiber);
  }

  private readonly pending = new Set<Scheduler.SchedulerDispatcher>();

  makeDispatcher(): Scheduler.SchedulerDispatcher {
    const dispatcher = this.scheduler.makeDispatcher();
    let tasks = 0;
    return {
      scheduleTask: (task, priority) => {
        tasks++;
        this.pending.add(dispatcher);
        dispatcher.scheduleTask(() => {
          if (--tasks === 0) this.pending.delete(dispatcher);
          task();
        }, priority);
      },
      flush: () => dispatcher.flush(),
    };
  }

  flush() {
    while (this.pending.size > 0)
      for (const dispatcher of this.pending) dispatcher.flush();
  }
}

// Only for fixtures whose external work is tracked SQL. TestClock sleepers
// and deliberately blocked Deferreds stay suspended. Drain every runnable
// continuation, wait for outstanding SQL, then drain again: zero outstanding
// statements AND zero runnable tasks establishes quiescence at this test time.
// A later broadcast alone is not a barrier: authorization reads can overtake
// one another. Provide `layer` to both the services and the test using `idle`.
export const makeIdleBarrier = (inFlight: () => number) => {
  const scheduler = new DrainableScheduler();
  const idle = Effect.callback<void>((resume) => {
    // Run outside the waiting fiber's evaluation to avoid reentrant flushing.
    // setImmediate lets real I/O progress; there is no sleep or stable-round
    // heuristic. Only completion of the tracked work permits success.
    const check = () => {
      scheduler.flush();
      if (inFlight() === 0) {
        clearTimeout(deadline);
        resume(Effect.void);
      } else pending = setImmediate(check);
    };
    let pending = setImmediate(check);
    const deadline = setTimeout(() => {
      clearImmediate(pending);
      resume(
        Effect.die(
          new Error(
            `Fixture did not become idle within ${IDLE_DEADLINE_MS}ms (${inFlight()} SQL statements in flight)`,
          ),
        ),
      );
    }, IDLE_DEADLINE_MS);
    return Effect.sync(() => {
      clearImmediate(pending);
      clearTimeout(deadline);
    });
  });
  return { idle, layer: Layer.succeed(Scheduler.Scheduler, scheduler) };
};
