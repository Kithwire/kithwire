import type { MessageNewFrame, MessageUpdatedFrame } from "@kithwire/chat-core";
import type { AttachmentRow } from "../db/attachments";
import type { MessageWithAttachments } from "../db/message-row";
import type { UserProfile } from "../user-profile/user-profiles";
import type { MessageInserted, MessageUpdated } from "./notification-payloads";

// A message ready to deliver, with the attachments already read when it was
// completed from its row.
export interface CompleteMessage {
  readonly message: MessageInserted;
  readonly files: ReadonlyArray<AttachmentRow> | undefined;
}

export interface AttachmentFrame {
  readonly id: number;
  readonly storage_key: string;
  readonly file_name: string;
  readonly mime_type: string;
  readonly file_size: number;
  readonly url: string;
}

// The row as a NOTIFY payload, for a message whose payload was truncated.
export const insertedFromRow = (
  row: MessageWithAttachments,
  channelType: string,
): MessageInserted => ({
  id: row.id,
  channel_id: row.channel_id,
  sender_id: row.sender_id,
  type: row.type,
  content: row.content,
  metadata: row.metadata,
  custom_type: row.custom_type,
  client_msg_id: row.client_msg_id,
  parent_id: row.parent_id,
  created_at: row.created_at.toISOString(),
  channel_type: channelType,
});

export const updatedFromRow = (
  row: MessageWithAttachments,
): MessageUpdated => ({
  event: "updated",
  id: row.id,
  channel_id: row.channel_id,
  content: row.content,
  metadata: row.metadata,
  updated_at: row.updated_at.toISOString(),
});

export const attachmentFrame = (
  row: AttachmentRow,
  url: string,
): AttachmentFrame => ({
  id: row.id,
  storage_key: row.storage_key,
  file_name: row.file_name,
  mime_type: row.mime_type,
  file_size: row.file_size,
  url,
});

// Every insert writes content and metadata (db/message-queries.ts); a row
// written otherwise reaches clients with the empty values the columns default to.
export const storedContent = (content: string | null): string => content ?? "";
export const storedMetadata = (
  metadata: Record<string, unknown> | null,
): Record<string, unknown> => metadata ?? {};

export const messageNewFrame = (
  message: MessageInserted,
  sender: UserProfile,
  attachments: ReadonlyArray<AttachmentFrame>,
): MessageNewFrame => ({
  type: "message.new",
  id: message.id,
  channel_id: message.channel_id,
  sender_id: message.sender_id,
  msg_type: message.type,
  content: storedContent(message.content),
  metadata: storedMetadata(message.metadata),
  custom_type: message.custom_type,
  client_msg_id: message.client_msg_id,
  parent_id: message.parent_id,
  created_at: message.created_at,
  sender,
  attachments: [...attachments],
});

export const messageUpdatedFrame = (
  edit: MessageUpdated,
): MessageUpdatedFrame => ({
  type: "message.updated",
  id: edit.id,
  channel_id: edit.channel_id,
  content: storedContent(edit.content),
  metadata: storedMetadata(edit.metadata),
  updated_at: edit.updated_at,
});
