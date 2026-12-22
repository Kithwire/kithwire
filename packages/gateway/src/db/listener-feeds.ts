import { MEMBERSHIP_TOPIC, messageTopic } from "../fanout/notify-topics";
import { Effect, Exit, Queue, type Scope, Stream } from "effect";
import type { Notification } from "./listener-session";

// Whether a feed takes the notifications of a topic (a Postgres channel).
export type TopicFilter = (topic: string) => boolean;

const everyTopic: TopicFilter = () => true;

// Most membership changes one recovery reconciles. More missed
// at once reconnect every socket instead.
export const MEMBERSHIP_RECOVERY_LIMIT = 10_000;

// One user's membership of one channel, whose change was missed.
export interface MembershipKey {
  readonly applicationId: string;
  readonly channelId: string;
  readonly userId: string;
}

// What a consumer of the listener reads. All three streams are subscribed when
// the feed opens, so nothing published after that is missed unannounced.
export interface MissedNotifications {
  readonly channels: ReadonlySet<string>;
  readonly topics: ReadonlySet<string>;
  readonly memberships: ReadonlyArray<MembershipKey>;
}

// The consumer supplies routing without coupling the queue to payload schemas.
export interface FeedNotification extends Notification {
  readonly channelId?: string;
  readonly membership?: MembershipKey;
  readonly decoded?: unknown;
  // Ingress order, where the consumer numbers its notifications.
  readonly sequence?: number;
}
export type NotificationRoute = (
  notification: Notification,
) => FeedNotification | undefined;
// Told of each routed notification the feed will never deliver: one the
// backlog had no room for, or one still held when the feed closes.
export type DroppedNotification = (notification: FeedNotification) => void;

export interface ListenerFeed {
  readonly notifications: Stream.Stream<FeedNotification>;
  // After each reconnect: notifications of every topic may have been missed.
  readonly reconnects: Stream.Stream<void>;
  // Exact message channels; topics only when channel-level evidence is unavailable.
  readonly missed: Stream.Stream<MissedNotifications>;
}

interface Subscriber {
  readonly accepts: TopicFilter;
  readonly route: NotificationRoute;
  readonly onDrop: DroppedNotification | undefined;
  readonly notifications: Queue.Queue<FeedNotification>;
  readonly dropped: Set<string>;
  readonly droppedChannels: Set<string>;
  readonly droppedMemberships: Map<string, MembershipKey>;
  // Both hold at most one pending signal: repeated signals coalesce.
  readonly droppedSignal: Queue.Queue<void>;
  readonly reconnected: Queue.Queue<void>;
}

const makeSubscriber = (
  accepts: TopicFilter,
  backlog: number,
  route: NotificationRoute,
  onDrop: DroppedNotification | undefined,
) =>
  Effect.gen(function* () {
    const subscriber: Subscriber = {
      accepts,
      route,
      onDrop,
      notifications: yield* Queue.dropping<FeedNotification>(backlog),
      dropped: new Set(),
      droppedChannels: new Set(),
      droppedMemberships: new Map(),
      droppedSignal: yield* Queue.sliding<void>(1),
      reconnected: yield* Queue.sliding<void>(1),
    };
    return subscriber;
  });

// What the feed still holds is never delivered: its consumer is told, as of
// a dropped notification.
const shutdownSubscriber = (subscriber: Subscriber) => {
  for (
    let taken = Queue.takeUnsafe(subscriber.notifications);
    taken !== undefined && Exit.isSuccess(taken);
    taken = Queue.takeUnsafe(subscriber.notifications)
  )
    subscriber.onDrop?.(taken.value);
  Queue.shutdownUnsafe(subscriber.notifications);
  Queue.shutdownUnsafe(subscriber.droppedSignal);
  Queue.shutdownUnsafe(subscriber.reconnected);
};

const feedOf = (subscriber: Subscriber): ListenerFeed => ({
  notifications: Stream.fromQueue(subscriber.notifications),
  reconnects: Stream.fromQueue(subscriber.reconnected),
  missed: Stream.fromQueue(subscriber.droppedSignal).pipe(
    Stream.map(() => {
      const topics: ReadonlySet<string> = new Set(subscriber.dropped);
      const channels = new Set(subscriber.droppedChannels);
      const memberships = [...subscriber.droppedMemberships.values()];
      subscriber.dropped.clear();
      subscriber.droppedChannels.clear();
      subscriber.droppedMemberships.clear();
      return { topics, channels, memberships };
    }),
  ),
});

const offerNotification = (
  subscriber: Subscriber,
  notification: Notification,
) => {
  if (!subscriber.accepts(notification.channel)) return;
  const routed = subscriber.route(notification);
  if (routed === undefined) return;
  if (Queue.offerUnsafe(subscriber.notifications, routed)) return;
  subscriber.onDrop?.(routed);
  const { channelId, membership } = routed;
  if (membership !== undefined) dropMembership(subscriber, membership);
  else if (channelId !== undefined) subscriber.droppedChannels.add(channelId);
  else subscriber.dropped.add(notification.channel);
  Queue.offerUnsafe(subscriber.droppedSignal, undefined);
};

const membershipKey = ({ applicationId, channelId, userId }: MembershipKey) =>
  JSON.stringify([applicationId, channelId, userId]);

// Exact pairs while they stay few; past the limit, the whole topic.
const dropMembership = (subscriber: Subscriber, membership: MembershipKey) => {
  if (subscriber.dropped.has(MEMBERSHIP_TOPIC)) return;
  subscriber.droppedMemberships.set(membershipKey(membership), membership);
  if (subscriber.droppedMemberships.size <= MEMBERSHIP_RECOVERY_LIMIT) return;
  subscriber.droppedMemberships.clear();
  subscriber.dropped.add(MEMBERSHIP_TOPIC);
};

const recoverSubscriber = (
  subscriber: Subscriber,
  missed: MissedNotifications,
) => {
  for (const topic of missed.topics)
    if (subscriber.accepts(topic)) subscriber.dropped.add(topic);
  for (const channel of missed.channels)
    if (subscriber.accepts(messageTopic(channel)))
      subscriber.droppedChannels.add(channel);
  if (subscriber.accepts(MEMBERSHIP_TOPIC))
    for (const membership of missed.memberships)
      dropMembership(subscriber, membership);
  if (
    subscriber.dropped.size > 0 ||
    subscriber.droppedChannels.size > 0 ||
    subscriber.droppedMemberships.size > 0
  )
    Queue.offerUnsafe(subscriber.droppedSignal, undefined);
  Queue.offerUnsafe(subscriber.reconnected, undefined);
};

// The listener's consumers. Each feed holds at most `backlog` notifications
// it has not consumed yet: a feed that falls further behind drops what does
// not fit and is told which topics it missed, instead of holding every
// notification until the process runs out of memory.
export const makeListenerFeeds = Effect.fnUntraced(function* (backlog: number) {
  const subscribers = new Set<Subscriber>();

  const publish = (notification: Notification) =>
    Effect.sync(() => {
      for (const subscriber of subscribers)
        offerNotification(subscriber, notification);
    });

  const reconnected = (missed: MissedNotifications) =>
    Effect.sync(() => {
      for (const subscriber of subscribers)
        recoverSubscriber(subscriber, missed);
    });

  const open = (
    accepts: TopicFilter = everyTopic,
    route: NotificationRoute = (notification) => notification,
    dropped?: DroppedNotification,
  ): Effect.Effect<ListenerFeed, never, Scope.Scope> =>
    Effect.acquireRelease(
      Effect.tap(
        makeSubscriber(accepts, backlog, route, dropped),
        (subscriber) => Effect.sync(() => subscribers.add(subscriber)),
      ),
      (subscriber) =>
        Effect.sync(() => {
          subscribers.delete(subscriber);
          shutdownSubscriber(subscriber);
        }),
    ).pipe(Effect.map(feedOf));

  const closeAll = Effect.sync(() => {
    for (const subscriber of subscribers) shutdownSubscriber(subscriber);
    subscribers.clear();
  });

  return { publish, reconnected, open, closeAll };
});
