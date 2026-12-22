import { Clock, Effect, Option } from "effect";
import { ChannelRepository } from "../db/channels";
import { AuthorizationSnapshots } from "../auth/authorization-snapshots";
import { Metrics } from "../observability/metrics";
import { UserProfiles } from "../user-profile/user-profiles";
import { Connections } from "../ws/connections";
import { makeAttachmentFrames } from "./attachment-frames";
import { makeMessageCompletion } from "./message-completion";
import { messageNewFrame, messageUpdatedFrame } from "./message-frames";
import type {
  MessageInserted,
  MessageNotification,
  MessageUpdated,
} from "./notification-payloads";

const NANOS_PER_SECOND = 1e9;

// Records how long a notification took from receipt to broadcast.
const makeBroadcastLatency = Effect.gen(function* () {
  const metrics = yield* Metrics;
  return (receivedAt: bigint) =>
    Effect.map(Clock.currentTimeNanos, (now) =>
      metrics.broadcastLatency.observe(
        Number(now - receivedAt) / NANOS_PER_SECOND,
      ),
    );
});

const makeUpdatedFanout = Effect.gen(function* () {
  const connections = yield* Connections;
  const complete = yield* makeMessageCompletion;
  const observeBroadcast = yield* makeBroadcastLatency;
  return Effect.fnUntraced(function* (
    notification: MessageUpdated,
    receivedAt: bigint,
  ) {
    const edit = yield* complete.updated(notification);
    if (Option.isNone(edit)) return;
    yield* connections.broadcastToChannel(
      edit.value.channel_id,
      messageUpdatedFrame(edit.value),
    );
    yield* observeBroadcast(receivedAt);
  });
});

const makeInsertedFanout = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const channels = yield* ChannelRepository;
  const connections = yield* Connections;
  const profiles = yield* UserProfiles;
  const complete = yield* makeMessageCompletion;
  const attachmentFrames = yield* makeAttachmentFrames;
  const observeBroadcast = yield* makeBroadcastLatency;
  return Effect.fnUntraced(function* (
    notification: MessageInserted,
    receivedAt: bigint,
  ) {
    const completed = yield* complete.inserted(notification);
    if (Option.isNone(completed)) return;
    const { message, files } = completed.value;
    const read = snapshots.channel(message.channel_id);
    const channel = yield* read.pipe(
      Effect.catchTag("AuthorizationChanged", () => read),
      Effect.catchTag("AuthorizationChanged", () =>
        channels.authorization(message.channel_id),
      ),
    );
    if (Option.isNone(channel))
      return yield* Effect.logWarning(
        "Channel of a new message no longer exists; not delivered",
      ).pipe(Effect.annotateLogs({ messageId: message.id }));
    const sender = yield* profiles.getProfile(
      message.sender_id,
      channel.value.application_id,
    );
    const attachments = yield* attachmentFrames(message, files);
    yield* connections.broadcastToChannel(
      message.channel_id,
      messageNewFrame(message, sender, attachments),
    );
    yield* observeBroadcast(receivedAt);
  });
});

// Turns message NOTIFY payloads into message.new and message.updated frames
// for the channel's connected members. Members with no socket are named on
// the message.new webhook event instead (webhooks/delivery.ts).
export const makeMessageFanout = Effect.gen(function* () {
  const connections = yield* Connections;
  const deliverUpdated = yield* makeUpdatedFanout;
  const deliverInserted = yield* makeInsertedFanout;
  const deliver = (notification: MessageNotification, receivedAt: bigint) =>
    "event" in notification
      ? notification.event === "deleted"
        ? connections.broadcastToChannel(notification.channel_id, {
            type: "message.deleted",
            channel_id: notification.channel_id,
            id: notification.id,
          })
        : deliverUpdated(notification, receivedAt)
      : deliverInserted(notification, receivedAt);
  return { deliver };
});
