import { CLIENT_ACTIONS, type ClientAction } from "../protocol/client-actions";
import type { CardActionRecord } from "../types/card";
import type { Channel, Participant } from "../types/channel";
import { isWireMessageId } from "../protocol/message-id";
import {
  type Attachment,
  MESSAGE_TYPES,
  type Message,
  type MessageType,
  type UploadUrlResponse,
} from "../types/message";
import { ChannelFullError, InvalidPayloadError } from "./errors";

// Gateway REST responses and WS frames use snake_case; the Message/Channel
// domain types use camelCase. Both SDKs and the core client share these
// converters so the two paths cannot drift.

// --- Ids ---

/**
 * Message ids reach the client as numbers or decimal strings
 * (isWireMessageId); every boundary funnels through here so `Message.id`,
 * update/delete events and `CardActionEvent.messageId` compare with strict
 * equality. Anything else is refused rather than turned into NaN.
 */
export function normalizeMessageId(value: unknown): number {
  if (!isWireMessageId(value))
    throw new InvalidPayloadError("message id", value);
  return Number(value);
}

export function normalizeOptionalMessageId(value: unknown): number | undefined {
  return value === undefined || value === null
    ? undefined
    : normalizeMessageId(value);
}

/** Nullable wire fields are optional in the domain types. */
const absentWhenNull = (value: unknown) => (value === null ? undefined : value);

export function normalizeMessage(raw: Record<string, unknown>): Message {
  return {
    id: normalizeMessageId(raw["id"]),
    channelId: raw["channel_id"] as string,
    senderId: raw["sender_id"] as string,
    type: normalizeMessageType(raw["type"]),
    content: raw["content"] as string,
    metadata: (raw["metadata"] as Record<string, unknown>) ?? {},
    customType: absentWhenNull(raw["custom_type"]) as string | undefined,
    clientMsgId: (raw["client_msg_id"] as string) ?? "",
    parentId: normalizeOptionalMessageId(raw["parent_id"]),
    isDeleted: Boolean(raw["is_deleted"]),
    createdAt: raw["created_at"] as string,
    updatedAt: (raw["updated_at"] ?? raw["created_at"]) as string,
    sender: raw["sender"] as Message["sender"],
    attachments: Array.isArray(raw["attachments"])
      ? (raw["attachments"] as Record<string, unknown>[]).map(
          normalizeAttachment,
        )
      : undefined,
    sendingStatus: "sent",
  };
}

function normalizeMessageType(value: unknown): MessageType {
  const type = MESSAGE_TYPES.find((known) => known === value);
  if (type) return type;
  throw new InvalidPayloadError("message type", value);
}

export function normalizeAttachment(raw: Record<string, unknown>): Attachment {
  return {
    id: normalizeOptionalMessageId(raw["id"]) ?? 0,
    storageKey: raw["storage_key"] as string,
    fileName: raw["file_name"] as string,
    mimeType: raw["mime_type"] as string,
    fileSize: raw["file_size"] as number,
    thumbnailKey: absentWhenNull(raw["thumbnail_key"]) as string | undefined,
    url: raw["url"] as string | undefined,
  };
}

export function normalizeUploadUrlResponse(
  raw: Record<string, unknown>,
): UploadUrlResponse {
  return {
    uploadUrl: raw["upload_url"] as string,
    storageKey: raw["storage_key"] as string,
    expiresAt: raw["expires_at"] as string,
  };
}

/** `{ [key]: value }` when the wire carried a string, else nothing. */
function optionalText<Key extends string>(
  key: Key,
  value: unknown,
): Partial<Record<Key, string>> {
  const present: Partial<Record<Key, string>> = {};
  if (typeof value === "string") present[key] = value;
  return present;
}

export function normalizeParticipant(
  raw: Record<string, unknown>,
): Participant {
  const metadata = (raw["metadata"] as Record<string, unknown>) ?? {};
  return {
    userId: raw["user_id"] as string,
    role: (raw["role"] as string) ?? "",
    metadata,
    joinedAt: raw["joined_at"] as string,
    leftAt: raw["left_at"] as string | undefined,
    isOnline: raw["is_online"] === true,
    presenceKnown: typeof raw["is_online"] === "boolean",
    isAgent: metadata["agent"] === true,
    ...optionalText("nickname", raw["nickname"]),
    ...optionalText("profileUrl", raw["profile_url"]),
  };
}

/** The caller's capabilities; an action outside CLIENT_ACTIONS is refused, as on the socket. */
function normalizeCapabilities(raw: unknown): ClientAction[] {
  if (!Array.isArray(raw)) return [];
  const known: readonly unknown[] = CLIENT_ACTIONS;
  if (!raw.every((action) => known.includes(action)))
    throw new InvalidPayloadError("capabilities", raw);
  return raw as ClientAction[];
}

export function normalizeChannel(raw: Record<string, unknown>): Channel {
  const participants = Array.isArray(raw["participants"])
    ? (raw["participants"] as Record<string, unknown>[]).map(
        normalizeParticipant,
      )
    : [];
  const lastMessageRaw = raw["last_message"] as
    | Record<string, unknown>
    | undefined;
  return {
    id: raw["id"] as string,
    type: raw["type"] as string,
    status: (raw["status"] as Channel["status"]) ?? "active",
    participants,
    metadata: (raw["metadata"] as Record<string, unknown>) ?? {},
    createdAt: raw["created_at"] as string,
    updatedAt: raw["updated_at"] as string,
    lastMessage: lastMessageRaw ? normalizeMessage(lastMessageRaw) : undefined,
    myCapabilities: normalizeCapabilities(raw["my_capabilities"]),
    unreadCount: (raw["unread_count"] as number) ?? 0,
  };
}

// --- Card Actions ---

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// --- REST refusals ---

/**
 * The gateway's ChannelFull refusal, `{ error, max_members }` with HTTP 400:
 * the one 400 body naming `max_members` (gateway rest/api/rest-errors.ts).
 */
export function normalizeChannelFull(
  status: number,
  body: string,
): ChannelFullError | null {
  if (status !== 400) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isPlainObject(raw)) return null;
  const error = raw["error"];
  const maxMembers = raw["max_members"];
  return typeof error === "string" &&
    typeof maxMembers === "number" &&
    Number.isInteger(maxMembers) &&
    maxMembers > 0
    ? new ChannelFullError(maxMembers, error)
    : null;
}

/** Returns null for entries that are not a well-formed `metadata._actions` record. */
export function normalizeCardAction(raw: unknown): CardActionRecord | null {
  if (!isPlainObject(raw)) return null;
  const userId = raw["user_id"];
  const action = raw["action"];
  const at = raw["at"];
  if (
    typeof userId !== "string" ||
    typeof action !== "string" ||
    typeof at !== "string"
  )
    return null;
  return {
    userId,
    action,
    data: isPlainObject(raw["data"]) ? raw["data"] : {},
    at,
  };
}

/**
 * Reads the gateway-written `metadata._actions` of a Custom Card. Malformed
 * entries are skipped individually; a missing or non-array value yields [].
 */
export function getCardActions(message: Message): CardActionRecord[] {
  const raw = message.metadata?.["_actions"];
  if (!Array.isArray(raw)) return [];
  const records: CardActionRecord[] = [];
  for (const entry of raw) {
    const record = normalizeCardAction(entry);
    if (record) records.push(record);
  }
  return records;
}
