import { MESSAGE_TYPES } from "../types/message";
import { CLIENT_ACTIONS } from "./client-actions";
import { ErrorCodes } from "./errors";
import {
  PRESENCE_STATUSES,
  STREAM_END_STATUSES,
  STREAM_KINDS,
  type ServerFrame,
} from "./frames";

// What every server frame carries: the one definition behind decodeServerFrame
// and the generated JSON Schemas (server-frame-schemas.ts) native SDKs use.

export type PrimitiveRule = "string" | "boolean" | "integer" | "id" | "object";

export type FieldRule =
  | PrimitiveRule
  | { oneOf: readonly (string | number)[] }
  | { arrayOf: FieldRule }
  | Shape;

/** An object's fields; optional ones may also be absent or null. Other fields are allowed. */
export interface Shape {
  required: Record<string, FieldRule>;
  optional?: Record<string, FieldRule>;
}

const MESSAGE_TYPE = { oneOf: MESSAGE_TYPES };

const attachment: Shape = {
  required: {
    storage_key: "string",
    file_name: "string",
    mime_type: "string",
    file_size: "integer",
  },
  optional: { id: "id", url: "string", thumbnail_key: "string" },
};

const message: Shape = {
  required: {
    id: "id",
    channel_id: "string",
    sender_id: "string",
    content: "string",
    metadata: "object",
    client_msg_id: "string",
    created_at: "string",
  },
  optional: {
    custom_type: "string",
    parent_id: "id",
    sender: "object",
    attachments: { arrayOf: attachment },
  },
};

const participant = {
  channel_id: "string",
  user_id: "string",
  role: "string",
  joined_at: "string",
  metadata: "object",
} as const;

const syncedMessage: Shape = {
  required: { ...message.required, type: MESSAGE_TYPE },
  optional: {
    ...message.optional,
    updated_at: "string",
    is_deleted: "boolean",
  },
};

// Keyed by every ServerFrame type, in the order of protocol/frames.ts; the
// mapped type makes a missing or misspelled type a compile error.
export const SERVER_FRAME_SHAPES: { [Type in ServerFrame["type"]]: Shape } = {
  "connection.established": {
    required: { user_id: "string", connected_at: "string" },
  },
  "connection.closing": { required: { reason: "string" } },
  "message.ack": {
    required: {
      ref: "string",
      id: "id",
      channel_id: "string",
      client_msg_id: "string",
      created_at: "string",
    },
  },
  "message.new": {
    required: { ...message.required, msg_type: MESSAGE_TYPE },
    optional: message.optional,
  },
  "message.updated": {
    required: {
      id: "id",
      channel_id: "string",
      content: "string",
      metadata: "object",
      updated_at: "string",
    },
  },
  "message.deleted": { required: { id: "id", channel_id: "string" } },
  "typing.update": {
    required: { channel_id: "string", user_id: "string", is_typing: "boolean" },
  },
  "stream.updated": {
    required: {
      channel_id: "string",
      stream_id: "string",
      kind: { oneOf: STREAM_KINDS },
      text: "string",
      sender_id: "string",
    },
  },
  "stream.ended": {
    required: {
      channel_id: "string",
      stream_id: "string",
      status: { oneOf: STREAM_END_STATUSES },
      sender_id: "string",
    },
  },
  "card.actioned": {
    required: {
      channel_id: "string",
      message_id: "id",
      action: "string",
      data: "object",
      user_id: "string",
      at: "string",
    },
  },
  "card.ack": { required: { ref: "string", message_id: "id" } },
  "presence.update": {
    required: { user_id: "string", status: { oneOf: PRESENCE_STATUSES } },
  },
  "read.updated": {
    required: {
      channel_id: "string",
      user_id: "string",
      last_read_msg_id: "id",
    },
  },
  "sync.response": {
    required: {
      channel_id: "string",
      messages: { arrayOf: syncedMessage },
      has_more: "boolean",
    },
  },
  "participant.joined": { required: participant },
  "participant.left": { required: { channel_id: "string", user_id: "string" } },
  "participant.updated": { required: participant },
  error: {
    required: { code: { oneOf: Object.values(ErrorCodes) }, message: "string" },
    optional: { ref: "string", id: "id", created_at: "string" },
  },
  "channel.capabilities": {
    required: {
      channel_id: "string",
      capabilities: { arrayOf: { oneOf: CLIENT_ACTIONS } },
    },
  },
};

/** Every server frame type, in the order of protocol/frames.ts. */
export const SERVER_FRAME_TYPES = Object.keys(
  SERVER_FRAME_SHAPES,
) as ServerFrame["type"][];

export function isShape(rule: FieldRule): rule is Shape {
  return typeof rule === "object" && "required" in rule;
}
