import type { PgConnection } from "@effect/sql-pg";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Schedule,
  type Scope,
} from "effect";
import { GatewayConfig } from "../config";
import {
  isMessageTopic,
  MEMBERSHIP_TOPIC,
  topicsForLane,
} from "../fanout/notify-topics";
import { Metrics } from "../observability/metrics";
import {
  type ListenerFeed,
  type DroppedNotification,
  type NotificationRoute,
  makeListenerFeeds,
  type TopicFilter,
} from "./listener-feeds";
import { messageGapRecovery } from "./listener-gap";
import type { ListenerCheckpoint } from "./listener-checkpoint";
import { membershipGapRecovery } from "./membership-gap";
import {
  type ListenerProbeOptions,
  openSession,
  closeSession,
  subscribeTopic,
  type Session,
  type Publish,
} from "./listener-session";

export type { ListenerFeed, TopicFilter } from "./listener-feeds";
export type { ListenerProbeOptions, Notification } from "./listener-session";

const RECONNECT_INITIAL_DELAY = Duration.millis(200);
const RECONNECT_MAX_DELAY = Duration.seconds(30);
const reconnectBackoff = Schedule.min([
  Schedule.exponential(RECONNECT_INITIAL_DELAY),
  Schedule.spaced(RECONNECT_MAX_DELAY),
]).pipe(Schedule.jittered);

// Fixed shard and global topics, restored together after a lane reconnect.
export class PgListener extends Context.Service<
  PgListener,
  {
    // The notifications of the topics `accepts` takes (every topic when
    // omitted), at most `listenerBacklog` of them unconsumed.
    openFeed(
      accepts?: TopicFilter,
      route?: NotificationRoute,
      dropped?: DroppedNotification,
    ): Effect.Effect<ListenerFeed, never, Scope.Scope>;
    // Whether every lane holds a live session with its topics confirmed. A
    // lane is not live from the moment its loss is noticed (a connection
    // error, or a probe past its hard budget) until it has reconnected.
    readonly established: Effect.Effect<boolean>;
  }
>()("@kithwire/gateway/db/PgListener") {
  // Fails when a first connection cannot be made: the gateway has no use
  // for a listener that never connected. Only a lost session is retried.
  static readonly layer = (probe: ListenerProbeOptions) =>
    Layer.effect(PgListener, makePgListener(probe));
}

// Opens the lane's sessions: the first, then a new one each time the live
// one is lost, announcing each reconnect.
const makeSessions = (
  topics: ReadonlyArray<string>,
  publish: Publish,
  connection: PgConnection.Config,
  probe: ListenerProbeOptions,
  liveTopics: Map<Session, number>,
  reconnected: (
    session: Session,
    checkpoint: ListenerCheckpoint | undefined,
  ) => Effect.Effect<void>,
) => {
  const connect = Effect.fn("PgListener.connect")(function* () {
    const session = yield* openSession(connection, probe);
    yield* Effect.forEach(
      topics,
      (topic) => subscribeTopic(session, publish, topic),
      { discard: true },
    ).pipe(Effect.onError(() => closeSession(session)));
    liveTopics.set(session, topics.length);
    return session;
  });

  const reconnect = Effect.sleep(RECONNECT_INITIAL_DELAY).pipe(
    Effect.andThen(
      connect().pipe(
        Effect.tapCause((cause) =>
          Effect.logWarning("Postgres listener reconnect failed", cause),
        ),
        Effect.retry(reconnectBackoff),
      ),
    ),
  );

  const supervise = Effect.fn("PgListener.supervise")(function* (
    first: Session,
  ) {
    const metrics = yield* Metrics;
    let session = first;
    const loop = Effect.gen(function* () {
      while (true) {
        yield* Deferred.await(session.lost).pipe(
          Effect.tapCause((cause) =>
            Effect.logWarning("Postgres listener connection lost", cause),
          ),
          Effect.catch((reason) =>
            Effect.sync(() =>
              metrics.listenerLanesLost.inc({
                reason:
                  reason._tag === "ListenerProbeTimeout"
                    ? "hard_timeout"
                    : "connection_error",
              }),
            ),
          ),
        );
        liveTopics.delete(session);
        // Close transport before its readers and probe.
        yield* Effect.uninterruptible(closeSession(session));
        const checkpoint = session.checkpoint;
        session = yield* reconnect;
        // Count actual lane recoveries, independently of coalesced feed signals.
        metrics.listenerReconnects.inc();
        yield* reconnected(session, checkpoint);
        yield* Effect.logInfo("Postgres listener reconnected").pipe(
          Effect.annotateLogs({ topics: topics.length }),
        );
      }
    });
    yield* loop.pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          liveTopics.delete(session);
          return closeSession(session);
        }),
      ),
    );
  });

  return { connect, supervise };
};

// What a lane's topics may have missed while it was lost: exact message
// channels and, on the membership lane, exact memberships (ADRs 0006, 0013).
const laneGapRecovery = (
  session: Session,
  topics: ReadonlyArray<string>,
  checkpoint: ListenerCheckpoint | undefined,
) =>
  Effect.all([
    messageGapRecovery(session, topics.filter(isMessageTopic), checkpoint),
    topics.includes(MEMBERSHIP_TOPIC)
      ? membershipGapRecovery(session, checkpoint)
      : Effect.succeed(undefined),
  ]).pipe(
    Effect.map(([messages, memberships]) =>
      memberships === undefined
        ? messages
        : {
            topics: new Set([...messages.topics, ...memberships.topics]),
            channels: messages.channels,
            memberships: memberships.memberships,
          },
    ),
  );

const makeLane = Effect.fn("PgListener.makeLane")(function* (
  feeds: Effect.Success<ReturnType<typeof makeListenerFeeds>>,
  connection: PgConnection.Config,
  probe: ListenerProbeOptions,
  topics: ReadonlyArray<string>,
  liveTopics: Map<Session, number>,
) {
  const { connect, supervise } = makeSessions(
    topics,
    feeds.publish,
    connection,
    probe,
    liveTopics,
    (session, checkpoint) =>
      laneGapRecovery(session, topics, checkpoint).pipe(
        Effect.flatMap(feeds.reconnected),
      ),
  );
  const first = yield* connect();
  yield* Effect.addFinalizer(() => {
    liveTopics.delete(first);
    return closeSession(first);
  });
  yield* Effect.forkScoped(supervise(first));
});

const makePgListener = Effect.fn("PgListener.make")(function* (
  probe: ListenerProbeOptions,
) {
  const { databaseUrl, listenerConnections, listenerBacklog } =
    yield* GatewayConfig;
  const feeds = yield* makeListenerFeeds(listenerBacklog);
  const liveTopics = new Map<Session, number>();
  (yield* Metrics).registerGauge({
    name: "kithwire_listener_topics",
    help: "Confirmed LISTEN topics on live Postgres listener sessions",
    read: () =>
      [...liveTopics.values()].reduce((total, count) => total + count, 0),
  });
  yield* Effect.addFinalizer(() => feeds.closeAll);
  yield* Effect.forEach(
    Array.from({ length: listenerConnections }, (_, lane) => lane),
    (lane) =>
      makeLane(
        feeds,
        { url: databaseUrl },
        probe,
        topicsForLane(lane, listenerConnections),
        liveTopics,
      ),
    { concurrency: "unbounded", discard: true },
  );
  yield* Effect.logInfo("Postgres listener connected").pipe(
    Effect.annotateLogs({ connections: listenerConnections }),
  );
  return PgListener.of({
    openFeed: feeds.open,
    established: Effect.sync(() => liveTopics.size === listenerConnections),
  });
});
