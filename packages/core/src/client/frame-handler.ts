import type {
  CardActionedFrame,
  ChannelCapabilitiesFrame,
  ErrorFrame,
  MessageAckFrame,
  MessageDeletedFrame,
  MessageNewFrame,
  MessageUpdatedFrame,
  ParticipantJoinedFrame,
  ParticipantLeftFrame,
  ParticipantUpdatedFrame,
  PresenceUpdateFrame,
  ReadUpdatedFrame,
  TypingUpdateFrame,
  ServerFrame,
  StreamEndedFrame,
  StreamUpdatedFrame,
  SyncResponseFrame,
} from "../protocol/frames";
import { ErrorCodes } from "../protocol/errors";
import type { PubSub } from "../pubsub/index";
import type { OfflineQueue } from "../queue/offline-queue";
import type { CardActionEvent } from "../types/card";
import type { MessageUpdate } from "../types/message";
import type { ChatEvents } from "./chat-events";
import { ProtocolError } from "./errors";
import {
  normalizeMessage,
  normalizeMessageId,
  normalizeParticipant,
} from "./normalize";
import type { PendingAcks } from "./pending-acks";
import type { RecoveryCoordinator } from "./recovery-coordinator";
import type { StreamExpiry } from "./stream-expiry";
import type { SyncCursors } from "./sync-cursors";

/** The client state a server frame can change. */
export interface FrameContext {
  events: PubSub<ChatEvents>;
  acks: PendingAcks;
  /** The unanswered sends, including those an earlier run left. */
  queue: Pick<OfflineQueue, "remove" | "sendOf">;
  cursors: SyncCursors;
  recovery: RecoveryCoordinator;
  streams: StreamExpiry;
  requestSync(channelId: string, lastMsgId: number): void;
}

/** Applies one decoded server frame to the client and publishes its event. */
export function handleServerFrame(ctx: FrameContext, frame: ServerFrame): void {
  const { events } = ctx;
  switch (frame.type) {
    case "connection.established":
      return;
    case "connection.closing":
      return events.publish("connection.closing", { reason: frame.reason });
    case "channel.capabilities":
      return events.publish("channel.capabilities", toCapabilities(frame));
    case "message.ack":
      return onMessageAck(ctx, frame);
    case "message.new":
      return onMessageNew(ctx, frame);
    case "message.updated":
      return onMessageUpdated(ctx, toMessageUpdate(frame));
    case "message.deleted":
      return onMessageDeleted(ctx, frame);
    case "typing.update":
      return events.publish("typing.update", toTypingEvent(frame));
    case "stream.updated":
      return onStreamUpdated(ctx, frame);
    case "stream.ended":
      return onStreamEnded(ctx, frame);
    case "card.ack":
      return ctx.acks.ackCard(frame.ref);
    case "card.actioned":
      return onCardActioned(ctx, toCardActionEvent(frame));
    case "presence.update":
      return events.publish("presence.update", toPresenceEvent(frame));
    case "read.updated":
      return events.publish("read.update", toReadEvent(frame));
    case "participant.joined":
      return events.publish("participant.joined", toJoinedEvent(frame));
    case "participant.left":
      return events.publish("participant.left", toLeftEvent(frame));
    case "participant.updated":
      return events.publish("participant.updated", toRoleEvent(frame));
    case "sync.response":
      return onSyncResponse(ctx, frame);
    case "error":
      if (!ctx.acks.settleError(frame) && !settleRestoredSend(ctx, frame))
        events.publish(
          "protocol.error",
          new ProtocolError(frame.code, frame.message, frame.ref),
        );
      return;
  }
}

/** Answers after which the same send may still succeed on a later connection. */
export const RETRYABLE_SEND_ERRORS: readonly number[] = [
  ErrorCodes.RATE_LIMIT_EXCEEDED,
  ErrorCodes.INTERNAL_ERROR,
];

/**
 * An error answering a send an earlier run left queued, which has no caller
 * to reject. True when it needs no report: the gateway already stored it.
 */
function settleRestoredSend(ctx: FrameContext, frame: ErrorFrame): boolean {
  const send = frame.ref ? ctx.queue.sendOf(frame.ref) : undefined;
  if (!send || RETRYABLE_SEND_ERRORS.includes(frame.code)) return false;
  ctx.queue.remove(send);
  return frame.code === ErrorCodes.DUPLICATE_MESSAGE;
}

function onMessageAck(ctx: FrameContext, frame: MessageAckFrame): void {
  // Also settles a send an earlier run left queued, which has no caller.
  ctx.queue.remove(frame);
  const sent = ctx.acks.ackMessage(frame);
  if (!sent) return;
  ctx.recovery.protect(frame.channel_id, sent.id);
  ctx.cursors.track(frame.channel_id, sent.id);
}

function onMessageNew(ctx: FrameContext, frame: MessageNewFrame): void {
  // A final Message reuses its Stream's id as client_msg_id ().
  ctx.streams.clear({
    channelId: frame.channel_id,
    streamId: frame.client_msg_id,
    senderId: frame.sender_id,
  });
  const message = normalizeMessage({ ...frame, type: frame.msg_type });
  ctx.recovery.protect(message.channelId, message.id);
  ctx.cursors.track(message.channelId, message.id);
  ctx.events.publish("message", message);
}

function toMessageUpdate(frame: MessageUpdatedFrame): MessageUpdate {
  return {
    id: normalizeMessageId(frame.id),
    channelId: frame.channel_id,
    content: frame.content,
    metadata: frame.metadata,
    updatedAt: frame.updated_at,
  };
}

function onMessageUpdated(ctx: FrameContext, update: MessageUpdate): void {
  ctx.recovery.recordUpdate(update);
  ctx.events.publish("message.updated", update);
}

function onMessageDeleted(ctx: FrameContext, frame: MessageDeletedFrame): void {
  const channelId = frame.channel_id;
  const messageId = normalizeMessageId(frame.id);
  ctx.recovery.recordDelete(channelId, messageId);
  ctx.events.publish("message.deleted", { channelId, messageId });
}

function onStreamUpdated(ctx: FrameContext, frame: StreamUpdatedFrame): void {
  const update = {
    channelId: frame.channel_id,
    streamId: frame.stream_id,
    kind: frame.kind,
    text: frame.text,
    senderId: frame.sender_id,
  };
  ctx.streams.arm(update);
  ctx.events.publish("stream.updated", update);
}

function onStreamEnded(ctx: FrameContext, frame: StreamEndedFrame): void {
  const end = {
    channelId: frame.channel_id,
    streamId: frame.stream_id,
    status: frame.status,
    senderId: frame.sender_id,
  };
  ctx.streams.clear(end);
  ctx.events.publish("stream.ended", end);
}

function toCardActionEvent(frame: CardActionedFrame): CardActionEvent {
  return {
    channelId: frame.channel_id,
    messageId: normalizeMessageId(frame.message_id),
    action: frame.action,
    data: frame.data,
    userId: frame.user_id,
    at: frame.at,
  };
}

function onCardActioned(ctx: FrameContext, event: CardActionEvent): void {
  ctx.recovery.recordCard(event);
  ctx.events.publish("card.actioned", event);
}

// Membership frames carry no presence. Only a presence update can fill that gap.
function toJoinedEvent(
  frame: ParticipantJoinedFrame,
): ChatEvents["participant.joined"] {
  return {
    channelId: frame.channel_id,
    participant: normalizeParticipant({ ...frame }),
  };
}

function toLeftEvent(
  frame: ParticipantLeftFrame,
): ChatEvents["participant.left"] {
  return { channelId: frame.channel_id, userId: frame.user_id };
}

function toRoleEvent(
  frame: ParticipantUpdatedFrame,
): ChatEvents["participant.updated"] {
  return {
    channelId: frame.channel_id,
    userId: frame.user_id,
    role: frame.role,
    participant: normalizeParticipant({ ...frame }),
  };
}

function toCapabilities(
  frame: ChannelCapabilitiesFrame,
): ChatEvents["channel.capabilities"] {
  return { channelId: frame.channel_id, capabilities: frame.capabilities };
}

function toTypingEvent(frame: TypingUpdateFrame): ChatEvents["typing.update"] {
  return {
    channelId: frame.channel_id,
    userId: frame.user_id,
    isTyping: frame.is_typing,
  };
}

function toPresenceEvent(
  frame: PresenceUpdateFrame,
): ChatEvents["presence.update"] {
  return { userId: frame.user_id, status: frame.status };
}

function toReadEvent(frame: ReadUpdatedFrame): ChatEvents["read.update"] {
  return {
    channelId: frame.channel_id,
    userId: frame.user_id,
    lastReadMsgId: normalizeMessageId(frame.last_read_msg_id),
  };
}

function onSyncResponse(ctx: FrameContext, frame: SyncResponseFrame): void {
  for (const row of frame.messages) {
    const message = normalizeMessage({ ...row });
    ctx.recovery.protect(frame.channel_id, message.id);
    ctx.cursors.track(frame.channel_id, message.id);
    ctx.events.publish("message", message);
  }
  const last = frame.messages.at(-1);
  const lastId = last && normalizeMessageId(last.id);
  // A page that does not move past the cursor asked for would be asked for
  // again: stop instead of looping with a server that never advances.
  if (
    frame.has_more &&
    lastId !== undefined &&
    ctx.cursors.advancesRequest(frame.channel_id, lastId)
  )
    ctx.requestSync(frame.channel_id, lastId);
  else ctx.recovery.syncFinished(frame.channel_id);
}
