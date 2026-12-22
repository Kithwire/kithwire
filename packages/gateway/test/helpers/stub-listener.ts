import { Effect, PubSub, Stream } from "effect";
import {
  type Notification,
  PgListener,
  type TopicFilter,
} from "../../src/db/pg-listener";

// A listener without Postgres: what is published to `notifications` reaches
// every feed that takes its topic, as the real listener's feeds do; LISTENs
// are no-ops and no feed ever falls behind.
export const makeStubListener = Effect.gen(function* () {
  const notifications = yield* PubSub.unbounded<Notification>();
  const reconnects = yield* PubSub.unbounded<void>();
  const listener = PgListener.of({
    openFeed: (accepts: TopicFilter = () => true) =>
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(notifications);
        const reconnection = yield* PubSub.subscribe(reconnects);
        return {
          notifications: Stream.fromSubscription(subscription).pipe(
            Stream.filter(({ channel }) => accepts(channel)),
          ),
          reconnects: Stream.fromSubscription(reconnection),
          missed: Stream.never,
        };
      }),
    established: Effect.succeed(true),
  });
  return { notifications, reconnects, listener };
});
