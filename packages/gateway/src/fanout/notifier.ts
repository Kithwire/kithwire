import type {
  FeedNotification,
  MissedNotifications,
} from "../db/listener-feeds";
import type { Notification } from "../db/listener-session";
import { routeLocalMessage } from "./notification-channel";
import { AuthorizationSnapshots } from "../auth/authorization-snapshots";
import { Cause, Clock, Effect, Layer, Schema, Stream } from "effect";
import { type ListenerFeed, PgListener } from "../db/pg-listener";
import { logFailureCause } from "../observability/failure-cause";
import { Connections } from "../ws/connections";
import { type FanoutRetryOptions, retryFanout } from "./fanout-retry";
import { watchMembershipCatchup } from "./membership-catchup";
import { makeMembershipFanout } from "./membership-fanout";
import type { MembershipOrder } from "./membership-order";
import {
  makeMembershipRecovery,
  membershipKey,
  routeMembership,
} from "./membership-recovery";
import { makeMessageFanout } from "./message-fanout";
import {
  MembershipChanged,
  MessageNotification,
} from "./notification-payloads";
import {
  messageTopic,
  isMessageTopic,
  MEMBERSHIP_TOPIC,
} from "./notify-topics";

// Fan-outs running at once per feed. More notifications wait in the
// listener's backlog, which is bounded: past it, recipients resync.
export const FANOUTS_IN_FLIGHT = 256;
const RECONNECT_CLOSE_CODE = 1011;
const MEMBERSHIP_MISSED_REASON = "Membership changes missed";

const decodeMessage = Schema.decodeUnknownEffect(MessageNotification);
const decodeMembership = Schema.decodeUnknownEffect(MembershipChanged);
const decodeMembershipPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(MembershipChanged),
);

// The value ingress parsed when it could, else the payload text.
const membershipOf = (notification: FeedNotification) =>
  "decoded" in notification
    ? decodeMembership(notification.decoded)
    : decodeMembershipPayload(notification.payload);

const skipUndecodable = <A>(
  handled: Effect.Effect<A, Schema.SchemaError>,
): Effect.Effect<A | void> =>
  handled.pipe(
    Effect.catchTag("SchemaError", (error) =>
      Effect.logWarning(
        `Skipped a NOTIFY payload that does not match its schema: ${error.message}`,
      ),
    ),
  );

// Closes a channel's online recipients with 1011 `sync:<channel>`, so they
// fetch what they missed.
const makeResync = Effect.gen(function* () {
  const connections = yield* Connections;
  return (channelId: string) =>
    connections.requestChannelSync(channelId).pipe(
      Effect.flatMap((recipients) =>
        Effect.logWarning(
          "Recipients told to resync a channel whose message they missed",
        ).pipe(Effect.annotateLogs({ channelId, recipients })),
      ),
      Effect.catchCause((cause) =>
        logFailureCause("Resync request failed", cause, "Error"),
      ),
    );
});

// The fallback when missed membership changes cannot be known: every socket
// reconnects, loading its memberships as stored.
// Nothing numbered before it is applied afterwards: every socket
// set up from then on reads a newer state.
const makeEverySocketReconnects = Effect.gen(function* () {
  const connections = yield* Connections;
  const snapshots = yield* AuthorizationSnapshots;
  return (reason: string) =>
    Effect.logError(reason).pipe(
      Effect.andThen(
        Effect.sync(() => {
          connections.membershipOrder.supersedeAll();
          snapshots.flush();
        }),
      ),
      Effect.andThen(
        connections.closeAll(RECONNECT_CLOSE_CODE, MEMBERSHIP_MISSED_REASON),
      ),
    );
});

// Applies one membership change, live or recovered: authorization first.
const makeApplyMembership = Effect.fnUntraced(function* (
  retrying: ReturnType<typeof retryFanout>,
  resync: (channelId: string) => Effect.Effect<void>,
) {
  const connections = yield* Connections;
  const snapshots = yield* AuthorizationSnapshots;
  const membership = yield* makeMembershipFanout;
  const invalidate = (applicationId: string, channelId: string) =>
    snapshots.enabled
      ? Effect.asVoid(
          connections.invalidateAuthorization(applicationId, channelId),
        )
      : Effect.void;
  const apply = (change: MembershipChanged, asOf?: number) =>
    invalidate(change.application_id, change.channel_id).pipe(
      Effect.andThen(
        retrying(membership.apply(change, asOf), resync(change.channel_id)),
      ),
    );
  return { invalidate, apply };
});

// Missed memberships reconciled with what is stored; when that fails, every
// socket reconnects.
const makeReconcile = Effect.fnUntraced(function* (
  order: MembershipOrder,
  { invalidate, apply }: Effect.Success<ReturnType<typeof makeApplyMembership>>,
  everySocket: (reason: string) => Effect.Effect<void>,
) {
  const recovery = yield* makeMembershipRecovery(order);
  return (missed: MissedNotifications["memberships"]) =>
    recovery
      .recover(missed, apply, (key) =>
        invalidate(key.applicationId, key.channelId),
      )
      .pipe(
        Effect.flatMap((recovered) =>
          Effect.logWarning(
            "Missed membership notifications reconciled with stored memberships",
          ).pipe(Effect.annotateLogs({ missed: missed.length, recovered })),
        ),
        Effect.catchCause((cause) =>
          logFailureCause("Membership recovery failed", cause, "Error").pipe(
            Effect.andThen(
              everySocket(
                "Missed memberships could not be read; every socket reconnects",
              ),
            ),
          ),
        ),
      );
});

// A live change, unless it is older than the state applied to its membership.
const liveMembership =
  (
    order: MembershipOrder,
    apply: (change: MembershipChanged, asOf: number) => Effect.Effect<void>,
  ) =>
  (sequence: number, change: MembershipChanged) => {
    const key = membershipKey(change.channel_id, change.user_id);
    return order.exclusive(
      key,
      Effect.suspend(() =>
        order.admitLive(key, sequence, change.action !== "updated")
          ? apply(change, sequence)
          : Effect.void,
      ),
    );
  };

const keyOf = (notification: FeedNotification) =>
  notification.membership === undefined
    ? undefined
    : membershipKey(
        notification.membership.channelId,
        notification.membership.userId,
      );

// Live membership changes, and missed ones reconciled with what is stored,
// applied per membership in ingress order (MembershipOrder).
const makeMembershipHandlers = Effect.fnUntraced(function* (
  retrying: ReturnType<typeof retryFanout>,
  resync: (channelId: string) => Effect.Effect<void>,
) {
  const order = (yield* Connections).membershipOrder;
  const applying = yield* makeApplyMembership(retrying, resync);
  const everySocket = yield* makeEverySocketReconnects;
  const reconcile = yield* makeReconcile(order, applying, everySocket);
  const live = liveMembership(order, applying.apply);
  // Numbers each notification at ingress, dropped or not, and counts it
  // outstanding for its membership until it is handled, dropped, or left
  // unhandled when the notifier closes. Each is settled once.
  const outstanding = new Set<FeedNotification>();
  const route = (notification: Notification): FeedNotification => {
    const routed = { ...routeMembership(notification), sequence: order.next() };
    const key = keyOf(routed);
    if (key !== undefined) {
      order.queued(key);
      outstanding.add(routed);
    }
    return routed;
  };
  const settle = (notification: FeedNotification) => {
    if (!outstanding.delete(notification)) return;
    order.settled(keyOf(notification)!);
  };
  return {
    routeMembership: route,
    droppedMembership: settle,
    // What the feed or its stream still held, never to be handled.
    settleOutstanding: Effect.sync(() => {
      for (const notification of [...outstanding]) settle(notification);
    }),
    membership: (notification: FeedNotification) => {
      const routed =
        notification.sequence === undefined
          ? route(notification)
          : notification;
      return membershipOf(routed).pipe(
        Effect.flatMap((change) => live(routed.sequence!, change)),
        skipUndecodable,
        Effect.ensuring(Effect.sync(() => settle(routed))),
      );
    },
    // Exact missed memberships are reconciled with what is stored; only when
    // they cannot be known does every socket reconnect.
    missedMemberships: ({ topics, memberships }: MissedNotifications) =>
      topics.has(MEMBERSHIP_TOPIC)
        ? everySocket(
            "Membership notifications missed beyond recovery; every socket reconnects",
          )
        : reconcile(memberships),
  };
});

// Handles one notification of each kind; a fan-out that still fails after its
// retries makes the channel's recipients resync.
export const makeNotificationHandlers = Effect.fnUntraced(function* (
  retry: FanoutRetryOptions,
) {
  const connections = yield* Connections;
  const messages = yield* makeMessageFanout;
  const resync = yield* makeResync;
  const retrying = retryFanout(retry);
  const memberships = yield* makeMembershipHandlers(retrying, resync);
  const routeMessage = routeLocalMessage(connections.hasChannel);
  return {
    ...memberships,
    routeMessage,
    message: Effect.fnUntraced(function* (notification: FeedNotification) {
      const receivedAt = yield* Clock.currentTimeNanos;
      const routed =
        "decoded" in notification ? notification : routeMessage(notification);
      if (routed === undefined) return;
      const message = yield* decodeMessage(routed.decoded);
      yield* retrying(
        messages.deliver(message, receivedAt),
        resync(message.channel_id),
      );
    }, skipUndecodable),
    missedMessages: ({ topics, channels }: MissedNotifications) => {
      const affected = new Set([...channels].filter(connections.hasChannel));
      if (topics.size > 0)
        for (const channel of connections.channelIds())
          if (topics.has(messageTopic(channel))) affected.add(channel);
      return Effect.logWarning(
        "Message notifications dropped from a full backlog or lost lane; affected channels resync",
      ).pipe(
        Effect.andThen(
          Effect.forEach([...affected], resync, { discard: true }),
        ),
      );
    },
  };
});

const consume = (
  feed: ListenerFeed,
  handle: (notification: FeedNotification) => Effect.Effect<void>,
) =>
  feed.notifications.pipe(
    Stream.mapEffect(
      (notification) =>
        handle(notification).pipe(
          // Nothing a notification does may stop the feed.
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              logFailureCause("Fan-out of a NOTIFY failed", cause, "Error"),
          ),
          Effect.annotateLogs({ channel: notification.channel }),
        ),
      { concurrency: FANOUTS_IN_FLIGHT, unordered: true },
    ),
    Stream.runDrain,
    Effect.forkScoped,
  );

// Turns the listener's message and membership notifications into frames for
// as long as the layer lives. Fan-outs run concurrently (so two messages can
// fan out out of order), and a failed one is retried. A message whose fan-out
// still fails, or whose notification was dropped from a full backlog, closes
// its channel's online recipients with 1011 `sync:<channel>`, so they fetch
// it. A membership change dropped from the backlog or missed by a lost lane
// is reconciled with the stored membership; only when the missed changes
// cannot be known does every socket close, to reconnect with what is stored.
export const notifierLayer = (retry: FanoutRetryOptions) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const listener = yield* PgListener;
      const handlers = yield* makeNotificationHandlers(retry);
      yield* watchMembershipCatchup;
      const messageFeed = yield* listener.openFeed(
        isMessageTopic,
        handlers.routeMessage,
      );
      const membershipFeed = yield* listener.openFeed(
        (topic) => topic === MEMBERSHIP_TOPIC,
        handlers.routeMembership,
        handlers.droppedMembership,
      );

      // Runs after the consumers below are interrupted: notifications their
      // streams had taken but not handled are settled too.
      yield* Effect.addFinalizer(() => handlers.settleOutstanding);
      yield* consume(messageFeed, handlers.message);
      yield* consume(membershipFeed, handlers.membership);
      yield* messageFeed.missed.pipe(
        Stream.runForEach(handlers.missedMessages),
        Effect.forkScoped,
      );
      yield* membershipFeed.missed.pipe(
        Stream.runForEach(handlers.missedMemberships),
        Effect.forkScoped,
      );
    }),
  );
