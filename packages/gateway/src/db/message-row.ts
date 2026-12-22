import { Schema } from "effect";
import type { AttachmentRow } from "./attachments";
import { BigintColumn, JsonbObjectColumn, TimestamptzColumn } from "./columns";

export const MessageRow = Schema.Struct({
  id: BigintColumn,
  channel_id: Schema.String,
  sender_id: Schema.String,
  type: Schema.Literals(["text", "file", "system", "custom"]),
  content: Schema.NullOr(Schema.String),
  metadata: Schema.NullOr(JsonbObjectColumn),
  custom_type: Schema.NullOr(Schema.String),
  client_msg_id: Schema.String,
  parent_id: Schema.NullOr(BigintColumn),
  is_deleted: Schema.Boolean,
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
});
export type MessageRow = typeof MessageRow.Type;

// What message reads select instead of `*`: the table also stores
// search_vector (sql/009), about as large as the content, which only the
// search's WHERE clause reads.
export const MESSAGE_COLUMNS: ReadonlyArray<string> = Object.keys(
  MessageRow.fields,
);

export type MessageWithAttachments = MessageRow & {
  readonly attachments: ReadonlyArray<AttachmentRow>;
};

// One page of history, or one channel's sync batch.
export interface MessageBatch {
  readonly messages: ReadonlyArray<MessageWithAttachments>;
  readonly hasMore: boolean;
}
