import type { MessageType, SendableMessageType } from "../types/message";
import type { UserInfo } from "../types/user";
import type { ClientAction } from "./client-actions";
import type { ErrorCode } from "./errors";

// --- Client → Server frames ---

export interface MessageSendFrame {
  type: "message.send";
  ref: string;
  channel_id: string;
  msg_type: SendableMessageType;
  content: string;
  metadata?: Record<string, unknown>;
  custom_type?: string;
  client_msg_id: string;
  parent_id?: number;
}

export interface MessageUpdateFrame {
  type: "message.update";
  ref: string;
  channel_id: string;
  message_id: number;
  content?: string;
  metadata?: Record<string, unknown>;
}

export interface MessageDeleteFrame {
  type: "message.delete";
  ref: string;
  channel_id: string;
  message_id: number;
}

export interface TypingStartFrame {
  type: "typing.start";
  channel_id: string;
}

export interface TypingStopFrame {
  type: "typing.stop";
  channel_id: string;
}

export interface ReadUpdateFrame {
  type: "read.update";
  channel_id: string;
  last_read_msg_id: number;
}

export interface SyncRequestFrame {
  type: "sync.request";
  channels: Array<{ channel_id: string; last_msg_id: number }>;
}

// --- Streams (ephemeral; see ) ---

export const STREAM_KINDS = ["text", "reasoning", "activity"] as const;
export type StreamKind = (typeof STREAM_KINDS)[number];

export const STREAM_END_STATUSES = ["cancelled", "failed"] as const;
export type StreamEndStatus = (typeof STREAM_END_STATUSES)[number];

export const STREAM_ACTIVITY_STATUSES = [
  "pending",
  "running",
  "done",
  "error",
] as const;
export type StreamActivityStatus = (typeof STREAM_ACTIVITY_STATUSES)[number];

/** One entry of an `activity` Stream; the `text` field carries a JSON array of these. */
export interface StreamActivityItem {
  id: string;
  label: string;
  status: StreamActivityStatus;
  tool_call_id?: string;
}

/** Snapshot of a Stream's current content. `text` replaces the previous value. */
export interface StreamUpdateFrame {
  type: "stream.update";
  ref?: string;
  channel_id: string;
  stream_id: string;
  kind: StreamKind;
  text: string;
}

export interface StreamEndFrame {
  type: "stream.end";
  ref?: string;
  channel_id: string;
  stream_id: string;
  status: StreamEndStatus;
}

// --- Card Actions (persisted on the card under the reserved metadata._actions) ---

/**
 * Wire shape of a participant's response to a Custom Card. The gateway appends
 * one entry per `card.action` to the card message's `metadata._actions`;
 * clients cannot write that key themselves. The camelCase domain type is
 * `CardActionRecord` in `types/card.ts`; convert with `getCardActions`.
 */
export interface CardActionRecordWire {
  user_id: string;
  action: string;
  data: Record<string, unknown>;
  /** ISO timestamp assigned by the gateway. */
  at: string;
}

export interface CardActionFrame {
  type: "card.action";
  ref: string;
  channel_id: string;
  message_id: number;
  action: string;
  data: Record<string, unknown>;
}

export type ClientFrame =
  | MessageSendFrame
  | MessageUpdateFrame
  | MessageDeleteFrame
  | TypingStartFrame
  | TypingStopFrame
  | ReadUpdateFrame
  | SyncRequestFrame
  | StreamUpdateFrame
  | StreamEndFrame
  | CardActionFrame;

// --- Server → Client frames ---

export const PRESENCE_STATUSES = ["online", "offline"] as const;
export type PresenceStatus = (typeof PRESENCE_STATUSES)[number];

/** One stored attachment; `url` is a presigned download URL. */
export interface AttachmentWire {
  id?: number;
  storage_key: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  url?: string;
  thumbnail_key?: string | null;
}

/**
 * A stored message as frames carry it. Nullable columns arrive as `null`;
 * older gateways may leave them out.
 */
export interface MessageWire {
  id: number;
  channel_id: string;
  sender_id: string;
  content: string;
  metadata: Record<string, unknown>;
  custom_type?: string | null;
  client_msg_id: string;
  parent_id?: number | null;
  created_at: string;
  /** The sender's profile; camelCase on the wire, as `UserInfo`. */
  sender?: UserInfo;
  attachments?: AttachmentWire[];
}

export interface ConnectionEstablishedFrame {
  type: "connection.established";
  user_id: string;
  connected_at: string;
}

export interface ConnectionClosingFrame {
  type: "connection.closing";
  reason: string;
}

export interface MessageAckFrame {
  type: "message.ack";
  ref: string;
  id: number;
  channel_id: string;
  client_msg_id: string;
  created_at: string;
}

/** A new message; `msg_type` because `type` names the frame. */
export interface MessageNewFrame extends MessageWire {
  type: "message.new";
  msg_type: MessageType;
}

export interface MessageUpdatedFrame {
  type: "message.updated";
  id: number;
  channel_id: string;
  content: string;
  metadata: Record<string, unknown>;
  updated_at: string;
}

export interface MessageDeletedFrame {
  type: "message.deleted";
  id: number;
  channel_id: string;
}

export interface TypingUpdateFrame {
  type: "typing.update";
  channel_id: string;
  user_id: string;
  is_typing: boolean;
}

export interface StreamUpdatedFrame {
  type: "stream.updated";
  channel_id: string;
  stream_id: string;
  kind: StreamKind;
  text: string;
  sender_id: string;
}

export interface StreamEndedFrame {
  type: "stream.ended";
  channel_id: string;
  stream_id: string;
  status: StreamEndStatus;
  sender_id: string;
}

export interface CardActionedFrame {
  type: "card.actioned";
  channel_id: string;
  message_id: number;
  action: string;
  data: Record<string, unknown>;
  user_id: string;
  /** ISO timestamp; identical to the `at` recorded in `metadata._actions`. */
  at: string;
}

export interface CardAckFrame {
  type: "card.ack";
  ref: string;
  message_id: number;
}

export interface PresenceUpdateFrame {
  type: "presence.update";
  user_id: string;
  status: PresenceStatus;
}

export interface ReadUpdatedFrame {
  type: "read.updated";
  channel_id: string;
  user_id: string;
  last_read_msg_id: number;
}

export interface SyncResponseFrame {
  type: "sync.response";
  channel_id: string;
  messages: Array<MessageWire & { type: MessageType }>;
  has_more: boolean;
}

/** A participant as stored when the frame was sent. */
export interface ParticipantWire {
  channel_id: string;
  user_id: string;
  role: string;
  joined_at: string;
  metadata: Record<string, unknown>;
}

export interface ParticipantJoinedFrame extends ParticipantWire {
  type: "participant.joined";
}

export interface ParticipantLeftFrame {
  type: "participant.left";
  channel_id: string;
  user_id: string;
}

export interface ParticipantUpdatedFrame extends ParticipantWire {
  type: "participant.updated";
}

/** A refused frame. A 4090 also names the message already stored for the send. */
export interface ErrorFrame {
  type: "error";
  ref?: string;
  code: ErrorCode;
  message: string;
  id?: number;
  created_at?: string;
}

export interface ChannelCapabilitiesFrame {
  type: "channel.capabilities";
  channel_id: string;
  capabilities: ClientAction[];
}

export type ServerFrame =
  | ChannelCapabilitiesFrame
  | ConnectionEstablishedFrame
  | ConnectionClosingFrame
  | MessageAckFrame
  | MessageNewFrame
  | MessageUpdatedFrame
  | MessageDeletedFrame
  | TypingUpdateFrame
  | StreamUpdatedFrame
  | StreamEndedFrame
  | CardActionedFrame
  | CardAckFrame
  | PresenceUpdateFrame
  | ReadUpdatedFrame
  | SyncResponseFrame
  | ParticipantJoinedFrame
  | ParticipantLeftFrame
  | ParticipantUpdatedFrame
  | ErrorFrame;
