import { Schema, Struct } from "effect";
import { MessageRow } from "../db/message-row";
import { ParticipantRow } from "../db/participants";

// Migration 010 builds message payloads from each event snapshot at enqueue.
// Timestamps stay the text Postgres produced.
export const MessageInserted = Schema.Struct({
  ...Struct.pick(MessageRow.fields, [
    "id",
    "channel_id",
    "sender_id",
    "type",
    "content",
    "metadata",
    "custom_type",
    "client_msg_id",
    "parent_id",
  ]),
  created_at: Schema.String,
  channel_type: Schema.String,
  // Migration 010 truncates above its 7,900-byte UTF-8 payload/topic guard.
  truncated: Schema.optionalKey(Schema.Boolean),
});
export type MessageInserted = typeof MessageInserted.Type;

// An edit, including Card Actions that append metadata.
export const MessageUpdated = Schema.Struct({
  event: Schema.Literal("updated"),
  ...Struct.pick(MessageRow.fields, [
    "id",
    "channel_id",
    "content",
    "metadata",
  ]),
  updated_at: Schema.String,
  // Oversized payload: completed from the persisted message.
  truncated: Schema.optionalKey(Schema.Boolean),
});
export type MessageUpdated = typeof MessageUpdated.Type;

export const MessageDeleted = Schema.Struct({
  event: Schema.Literal("deleted"),
  id: MessageRow.fields.id,
  channel_id: Schema.String,
});

export const MessageNotification = Schema.Union([
  MessageDeleted,
  MessageUpdated,
  MessageInserted,
]);
export type MessageNotification = typeof MessageNotification.Type;

// Payload of pg_notify('kithwire_membership'): notify_membership_change in
// sql/012_sharded_notify_topics.sql.
export const MembershipChanged = Schema.Struct({
  application_id: Schema.String,
  ...Struct.pick(ParticipantRow.fields, ["channel_id", "user_id", "role"]),
  action: Schema.Literals(["joined", "left", "updated"]),
  joined_at: Schema.String,
  // The membership's activation (migration 021): a rejoin takes a new one.
  activation: Schema.Int,
});
export type MembershipChanged = typeof MembershipChanged.Type;
