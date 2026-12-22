import { Clock, Context, Effect, Layer, Queue } from "effect";
import { type Connection, SESSION_EXPIRED } from "./connection";
import { DeadlineHeap } from "./deadline-heap";
import { closeSession } from "./session-close";

// Closes each connection with 4001 `session_expired` when its session
// expires, so the client refreshes it. One fiber waits for the earliest
// expiry of all connections: a sleeping fiber per socket would cost every
// idle socket a fiber, its stack and a timer.
export class SessionExpiry extends Context.Service<
  SessionExpiry,
  {
    addUnsafe(connection: Connection): () => void;
  }
>()("@kithwire/gateway/ws/SessionExpiry") {
  static readonly layer = Layer.effect(
    SessionExpiry,
    Effect.gen(function* () {
      const deadlines = new DeadlineHeap<Connection>();
      // Wakes the waiter when an earlier expiry may have arrived.
      const changed = yield* Queue.sliding<void>(1);

      const closeExpired = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        for (const connection of deadlines.takeDue(now))
          yield* closeSession(connection, SESSION_EXPIRED, "expiry");
        const nextAt = deadlines.earliest()?.at;
        yield* nextAt === undefined
          ? Queue.take(changed)
          : Effect.raceFirst(Queue.take(changed), Effect.sleep(nextAt - now));
      });
      yield* Effect.forkScoped(Effect.forever(closeExpired));

      const addUnsafe = (connection: Connection) => {
        const entry = deadlines.add(connection.principal.expiresAt, connection);
        Queue.offerUnsafe(changed, undefined);
        return () => {
          deadlines.remove(entry);
        };
      };
      return SessionExpiry.of({ addUnsafe });
    }),
  );
}
