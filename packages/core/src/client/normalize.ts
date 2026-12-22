import { CLIENT_ACTIONS, type ClientAction } from "../protocol/client-actions";
import type { CardActionRecord } from "../types/card";
import type {
  Channel,
  ChannelListPage,
  ChannelSummary,
  Participant,
  UnreadSummary,
} from "../types/channel";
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
  const rawContent = raw["content"];
  if (
    rawContent !== undefined &&
    rawContent !== null &&
    typeof rawContent !== "string"
  ) {
    throw new InvalidPayloadError("message content", rawContent);
  }
  return {
    id: normalizeMessageId(raw["id"]),
    channelId: raw["channel_id"] as string,
    senderId: raw["sender_id"] as string,
    type: normalizeMessageType(raw["type"]),
    content: rawContent ?? "",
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
    | null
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

const CHANNEL_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "ended",
  "archived",
]);

function requireNonEmptyString(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0)
    throw new InvalidPayloadError(field, value);
  return value;
}

function requireNonNegativeInt(field: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    throw new InvalidPayloadError(field, value);
  return value;
}

function validateOptionalNullableString(field: string, value: unknown): void {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new InvalidPayloadError(field, value);
  }
}

function validateNestedParticipant(raw: unknown): void {
  if (!isPlainObject(raw)) throw new InvalidPayloadError("participant", raw);
  requireNonEmptyString("participant.user_id", raw["user_id"]);
  if (raw["role"] !== undefined && typeof raw["role"] !== "string") {
    throw new InvalidPayloadError("participant.role", raw["role"]);
  }
  requireNonEmptyString("participant.joined_at", raw["joined_at"]);
  validateOptionalNullableString("participant.left_at", raw["left_at"]);
  if (raw["is_online"] !== undefined && typeof raw["is_online"] !== "boolean") {
    throw new InvalidPayloadError("participant.is_online", raw["is_online"]);
  }
  validateOptionalNullableString("participant.nickname", raw["nickname"]);
  validateOptionalNullableString("participant.profile_url", raw["profile_url"]);
  if (
    raw["metadata"] !== undefined &&
    raw["metadata"] !== null &&
    !isPlainObject(raw["metadata"])
  ) {
    throw new InvalidPayloadError("participant.metadata", raw["metadata"]);
  }
}

function validateNestedAttachment(raw: unknown): void {
  if (!isPlainObject(raw)) {
    throw new InvalidPayloadError("last_message.attachments[]", raw);
  }
  if (
    raw["id"] !== undefined &&
    raw["id"] !== null &&
    raw["id"] !== 0 &&
    !isWireMessageId(raw["id"])
  ) {
    throw new InvalidPayloadError("last_message.attachments[].id", raw["id"]);
  }
  requireNonEmptyString(
    "last_message.attachments[].storage_key",
    raw["storage_key"],
  );
  requireNonEmptyString(
    "last_message.attachments[].file_name",
    raw["file_name"],
  );
  requireNonEmptyString(
    "last_message.attachments[].mime_type",
    raw["mime_type"],
  );
  requireNonNegativeInt(
    "last_message.attachments[].file_size",
    raw["file_size"],
  );
  validateOptionalNullableString(
    "last_message.attachments[].thumbnail_key",
    raw["thumbnail_key"],
  );
  validateOptionalNullableString("last_message.attachments[].url", raw["url"]);
}

function validateNestedMessage(raw: unknown): void {
  if (!isPlainObject(raw)) throw new InvalidPayloadError("last_message", raw);
  normalizeMessageId(raw["id"]);
  requireNonEmptyString("last_message.channel_id", raw["channel_id"]);
  requireNonEmptyString("last_message.sender_id", raw["sender_id"]);
  normalizeMessageType(raw["type"]);
  if (raw["msg_type"] !== undefined && raw["msg_type"] !== null) {
    normalizeMessageType(raw["msg_type"]);
    if (raw["msg_type"] !== raw["type"]) {
      throw new InvalidPayloadError("last_message.msg_type", raw["msg_type"]);
    }
  }
  requireNonEmptyString("last_message.created_at", raw["created_at"]);
  if (
    raw["updated_at"] !== undefined &&
    raw["updated_at"] !== null &&
    (typeof raw["updated_at"] !== "string" || raw["updated_at"].length === 0)
  ) {
    throw new InvalidPayloadError("last_message.updated_at", raw["updated_at"]);
  }
  validateOptionalNullableString("last_message.content", raw["content"]);
  validateOptionalNullableString(
    "last_message.custom_type",
    raw["custom_type"],
  );
  validateOptionalNullableString(
    "last_message.client_msg_id",
    raw["client_msg_id"],
  );
  if (raw["parent_id"] !== undefined && raw["parent_id"] !== null) {
    normalizeMessageId(raw["parent_id"]);
  }
  if (
    raw["is_deleted"] !== undefined &&
    typeof raw["is_deleted"] !== "boolean"
  ) {
    throw new InvalidPayloadError("last_message.is_deleted", raw["is_deleted"]);
  }
  if (
    raw["metadata"] !== undefined &&
    raw["metadata"] !== null &&
    !isPlainObject(raw["metadata"])
  ) {
    throw new InvalidPayloadError("last_message.metadata", raw["metadata"]);
  }
  if (raw["sender"] !== undefined && raw["sender"] !== null) {
    if (!isPlainObject(raw["sender"])) {
      throw new InvalidPayloadError("last_message.sender", raw["sender"]);
    }
    requireNonEmptyString(
      "last_message.sender.userId",
      raw["sender"]["userId"],
    );
    if (typeof raw["sender"]["nickname"] !== "string") {
      throw new InvalidPayloadError(
        "last_message.sender.nickname",
        raw["sender"]["nickname"],
      );
    }
    validateOptionalNullableString(
      "last_message.sender.profileUrl",
      raw["sender"]["profileUrl"],
    );
  }
  if (raw["attachments"] !== undefined && raw["attachments"] !== null) {
    if (!Array.isArray(raw["attachments"])) {
      throw new InvalidPayloadError(
        "last_message.attachments",
        raw["attachments"],
      );
    }
    for (const att of raw["attachments"]) validateNestedAttachment(att);
  }
}

export function normalizeChannelSummary(
  raw: Record<string, unknown>,
): ChannelSummary {
  if (!isPlainObject(raw)) throw new InvalidPayloadError("channel", raw);
  requireNonEmptyString("channel.id", raw["id"]);
  requireNonEmptyString("channel.type", raw["type"]);
  requireNonEmptyString("channel.created_at", raw["created_at"]);
  requireNonEmptyString("channel.updated_at", raw["updated_at"]);
  if (
    raw["status"] !== undefined &&
    (typeof raw["status"] !== "string" || !CHANNEL_STATUSES.has(raw["status"]))
  ) {
    throw new InvalidPayloadError("channel.status", raw["status"]);
  }
  if (raw["participants"] !== undefined) {
    if (!Array.isArray(raw["participants"])) {
      throw new InvalidPayloadError(
        "channel.participants",
        raw["participants"],
      );
    }
    for (const entry of raw["participants"]) validateNestedParticipant(entry);
  }
  if (
    raw["my_capabilities"] !== undefined &&
    !Array.isArray(raw["my_capabilities"])
  ) {
    throw new InvalidPayloadError(
      "channel.my_capabilities",
      raw["my_capabilities"],
    );
  }
  if (
    raw["metadata"] !== undefined &&
    raw["metadata"] !== null &&
    !isPlainObject(raw["metadata"])
  ) {
    throw new InvalidPayloadError("channel.metadata", raw["metadata"]);
  }
  if (raw["unread_count"] !== undefined) {
    requireNonNegativeInt("channel.unread_count", raw["unread_count"]);
  }
  if (
    raw["unread_count_capped"] !== undefined &&
    typeof raw["unread_count_capped"] !== "boolean"
  ) {
    throw new InvalidPayloadError(
      "channel.unread_count_capped",
      raw["unread_count_capped"],
    );
  }
  if (raw["participant_count"] !== undefined) {
    requireNonNegativeInt(
      "channel.participant_count",
      raw["participant_count"],
    );
  }
  if (
    raw["last_activity_at"] !== undefined &&
    (typeof raw["last_activity_at"] !== "string" ||
      raw["last_activity_at"].length === 0)
  ) {
    throw new InvalidPayloadError(
      "channel.last_activity_at",
      raw["last_activity_at"],
    );
  }
  if (raw["last_message"] !== undefined && raw["last_message"] !== null) {
    validateNestedMessage(raw["last_message"]);
  }
  const channel = normalizeChannel(raw);
  const participantCount =
    raw["participant_count"] !== undefined
      ? (raw["participant_count"] as number)
      : channel.participants.length;
  const lastActivityAt =
    typeof raw["last_activity_at"] === "string"
      ? raw["last_activity_at"]
      : (channel.lastMessage?.createdAt ?? channel.createdAt);
  return {
    ...channel,
    participantCount,
    lastActivityAt,
    lastReadMsgId: normalizeOptionalMessageId(raw["last_read_msg_id"]),
    unreadCountCapped: raw["unread_count_capped"] === true,
  };
}

export function normalizeChannelListPage(
  raw: Record<string, unknown>,
): ChannelListPage {
  if (!isPlainObject(raw) || !Array.isArray(raw["channels"]))
    throw new InvalidPayloadError("channels", raw?.["channels"]);
  const nextCursor = raw["next_cursor"];
  if (
    nextCursor !== null &&
    nextCursor !== undefined &&
    typeof nextCursor !== "string"
  )
    throw new InvalidPayloadError("next_cursor", nextCursor);
  return {
    channels: (raw["channels"] as Record<string, unknown>[]).map(
      normalizeChannelSummary,
    ),
    nextCursor: typeof nextCursor === "string" ? nextCursor : null,
  };
}

export function normalizeUnreadSummary(
  raw: Record<string, unknown>,
): UnreadSummary {
  if (!isPlainObject(raw)) throw new InvalidPayloadError("unread summary", raw);
  const unreadChannels = requireNonNegativeInt(
    "unread_channels",
    raw["unread_channels"],
  );
  const unreadMessages = requireNonNegativeInt(
    "unread_messages",
    raw["unread_messages"],
  );
  if (raw["capped"] !== undefined && typeof raw["capped"] !== "boolean") {
    throw new InvalidPayloadError("capped", raw["capped"]);
  }
  return {
    unreadChannels,
    unreadMessages,
    capped: raw["capped"] === true,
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
