import type { UserInfo } from "./user";
import type { CardActionEvent } from "./card";

export type SendingStatus = "pending" | "sent" | "failed";
/** The message types the messages table allows (gateway sql/001_schema.sql CHECK). */
export const MESSAGE_TYPES = ["text", "file", "system", "custom"] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

/** Participants cannot send `system` messages; the gateway answers 4000. */
export const SENDABLE_MESSAGE_TYPES = ["text", "file", "custom"] as const;
export type SendableMessageType = (typeof SENDABLE_MESSAGE_TYPES)[number];

export interface Attachment {
  id: number;
  storageKey: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  thumbnailKey?: string;
  url?: string;
}

export interface Message {
  id: number;
  channelId: string;
  senderId: string;
  type: MessageType;
  content: string;
  metadata: Record<string, unknown>;
  customType?: string;
  clientMsgId: string;
  parentId?: number;
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string;
  sender?: UserInfo;
  attachments?: Attachment[];
  sendingStatus: SendingStatus;
}

export interface MessageUpdate {
  id: number;
  channelId: string;
  content: string;
  metadata: Record<string, unknown>;
  updatedAt: string;
}

/** A silent latest-page refresh, separate from new-message notifications. */
export interface MessagesRefresh {
  channelId: string;
  messages: Message[];
  hasMore: boolean;
  /** Live mutations received after the HTTP request started take precedence. */
  protectedIds: number[];
  /** Deletions recorded while the page loaded; empty for a plain page. */
  deletedIds: number[];
  /** Edits recorded while the page loaded; empty for a plain page. */
  updates: MessageUpdate[];
  /** Card Actions recorded while the page loaded; empty for a plain page. */
  cardActions: CardActionEvent[];
}

export interface SendMessageParams {
  type?: SendableMessageType;
  content: string;
  metadata?: Record<string, unknown>;
  customType?: string;
  /**
   * Generated when omitted. Reusing one makes retries idempotent: while a
   * send with this id awaits its acknowledgement, sendMessage returns that
   * send instead of sending again; afterwards the gateway answers 4090.
   */
  clientMsgId?: string;
  parentId?: number;
}

export interface UpdateMessageParams {
  content?: string;
  metadata?: Record<string, unknown>;
}

export interface PendingMessage {
  localMessage: Message;
  promise: Promise<Message>;
}

export interface GetMessagesParams {
  before?: number;
  after?: number;
  limit?: number;
}

export interface UploadUrlParams {
  fileName: string;
  mimeType: string;
  fileSize: number;
}

/** A file already uploaded to the presigned URL `requestUpload` returned. */
export interface FileAttachmentParams {
  storageKey: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
}

export interface SendFileMessageParams {
  attachments: FileAttachmentParams[];
  content?: string;
  /** Generated when omitted; see SendMessageParams.clientMsgId. */
  clientMsgId?: string;
  metadata?: Record<string, unknown>;
}

export interface UploadUrlResponse {
  uploadUrl: string;
  storageKey: string;
  expiresAt: string;
}
