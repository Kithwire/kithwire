import {
  type ClientFrame,
  MESSAGE_CONTENT_MAX,
  METADATA_MAX_BYTES,
  STREAM_ACTIVITY_ID_MAX,
  STREAM_ACTIVITY_LABEL_MAX,
  STREAM_ACTIVITY_MAX_ITEMS,
  STREAM_ACTIVITY_STATUSES,
  STREAM_END_STATUSES,
  STREAM_KINDS,
  STREAM_REASONING_MAX,
  SYNC_BATCH_MAX,
} from "@kithwire/chat-core";
import Ajv from "ajv";
import { UUID } from "../auth/identifiers";

type Schema = Record<string, unknown>;
// Limits and patterns below are shared with the REST schemas (rest/api).
export const DEFAULT_TEXT_MAX = 128;
export const CHANNEL_TYPE_MAX = 64;
export const PARTICIPANT_ROLE_MAX = 64;
export const CUSTOM_TYPE_MAX = 64;
export const STORAGE_KEY_MAX = 1024;
export const FILE_NAME_MAX = 255;
export const MIME_TYPE_MAX = 255;
export const MESSAGE_ATTACHMENTS_MAX = 1;
export const UUID_PATTERN = UUID.source;
export const WIRE_ID_PATTERN = "^[1-9][0-9]{0,14}$";
export const CURSOR_PATTERN = "^(0|[1-9][0-9]{0,14})$";
const text = (maxLength = DEFAULT_TEXT_MAX): Schema => ({
  type: "string",
  minLength: 1,
  maxLength,
});
const uuid = { type: "string", pattern: UUID_PATTERN };
const positiveNumber = {
  type: "integer",
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
// Clients may send BIGINT identifiers as numbers or as decimal strings.
const id = {
  anyOf: [positiveNumber, { type: "string", pattern: WIRE_ID_PATTERN }],
};
// A wire id may be a decimal string; the database takes a number. Every id
// read from a frame, body, query or route param goes through here. Echo the
// number to clients too (ws/frame-decoder.ts normalizes frames once).
export const wireId = (value: number | string): number => Number(value);
export const optionalWireId = (
  value: number | string | undefined,
): number | undefined => (value === undefined ? undefined : wireId(value));
const cursor = {
  anyOf: [
    { ...positiveNumber, minimum: 0 },
    { type: "string", pattern: CURSOR_PATTERN },
  ],
};
const metadata = { type: "object", additionalProperties: true };
// A text message must say something; file and custom messages may carry no
// content. One rule for message.send and REST POST.
export const TEXT_WITHOUT_CONTENT = "Text messages must have content";
export const lacksRequiredContent = (
  type: "text" | "file" | "custom",
  content: string | undefined,
): boolean => type === "text" && !content;
const content = { type: "string", maxLength: MESSAGE_CONTENT_MAX };
const messageType = { enum: ["text", "file", "custom"] };
const object = (
  properties: Record<string, Schema>,
  required: string[] = [],
): Schema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const attachment = object(
  {
    storage_key: text(STORAGE_KEY_MAX),
    file_name: text(FILE_NAME_MAX),
    mime_type: text(MIME_TYPE_MAX),
    file_size: positiveNumber,
  },
  ["storage_key", "file_name", "mime_type", "file_size"],
);
const message = {
  content,
  metadata,
  custom_type: text(CUSTOM_TYPE_MAX),
  client_msg_id: uuid,
  parent_id: id,
  attachments: {
    type: "array",
    maxItems: MESSAGE_ATTACHMENTS_MAX,
    items: attachment,
  },
};
const update = { content, metadata };
// Card Action responses are recorded by the gateway under metadata._actions.
const RESERVED_METADATA_KEYS = ["_actions"] as const;
const CARD_ACTION_MAX = 64;
const cardAction = text(CARD_ACTION_MAX);
const cardData = { type: "object", additionalProperties: true };
// Streams are ephemeral snapshots. The schema admits the largest
// kind; per-kind caps are enforced in ws/handlers/stream.ts.
const streamText = { type: "string", maxLength: STREAM_REASONING_MAX };
const streamActivity = {
  type: "array",
  maxItems: STREAM_ACTIVITY_MAX_ITEMS,
  items: object(
    {
      id: text(STREAM_ACTIVITY_ID_MAX),
      label: text(STREAM_ACTIVITY_LABEL_MAX),
      status: { enum: [...STREAM_ACTIVITY_STATUSES] },
      tool_call_id: text(STREAM_ACTIVITY_ID_MAX),
    },
    ["id", "label", "status"],
  ),
};

const common = { type: text(32), ref: text(128), channel_id: uuid };
export const frameSchemas = {
  "message.send": object({ ...common, ...message, msg_type: messageType }, [
    "type",
    "ref",
    "channel_id",
    "client_msg_id",
  ]),
  "message.update": object({ ...common, ...update, message_id: id }, [
    "type",
    "ref",
    "channel_id",
    "message_id",
  ]),
  "message.delete": object({ ...common, message_id: id }, [
    "type",
    "ref",
    "channel_id",
    "message_id",
  ]),
  "typing.start": object(common, ["type", "channel_id"]),
  "typing.stop": object(common, ["type", "channel_id"]),
  "stream.update": object(
    {
      ...common,
      stream_id: uuid,
      kind: { enum: [...STREAM_KINDS] },
      text: streamText,
    },
    ["type", "channel_id", "stream_id", "kind", "text"],
  ),
  "stream.end": object(
    { ...common, stream_id: uuid, status: { enum: [...STREAM_END_STATUSES] } },
    ["type", "channel_id", "stream_id", "status"],
  ),
  "card.action": object(
    { ...common, message_id: id, action: cardAction, data: cardData },
    ["type", "ref", "channel_id", "message_id", "action", "data"],
  ),
  "read.update": object({ ...common, last_read_msg_id: id }, [
    "type",
    "channel_id",
    "last_read_msg_id",
  ]),
  "sync.request": object(
    {
      type: text(32),
      ref: text(128),
      channels: {
        type: "array",
        maxItems: SYNC_BATCH_MAX,
        items: object({ channel_id: uuid, last_msg_id: cursor }, [
          "channel_id",
          "last_msg_id",
        ]),
      },
    },
    ["type", "channels"],
  ),
} satisfies Record<ClientFrame["type"], Schema>;
const ajv = new Ajv({ coerceTypes: false, removeAdditional: false });
const validators = Object.fromEntries(
  Object.entries(frameSchemas).map(([type, schema]) => [
    type,
    ajv.compile(schema),
  ]),
);
const activityValidator = ajv.compile(streamActivity);
/** Parses an `activity` Stream's `text` and checks it is a bounded array of activity items. */
export function parseStreamActivity(
  text: string,
): Record<string, unknown>[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return activityValidator(parsed)
    ? (parsed as Record<string, unknown>[])
    : null;
}
/** True when a client-supplied metadata object tries to set a gateway-owned key. */
export function hasReservedMetadataKey(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    return false;
  return RESERVED_METADATA_KEYS.some((key) => Object.hasOwn(metadata, key));
}
/**
 * Nesting cap for the same values. JSON.stringify recurses, so a value nested
 * a few thousand levels deep (a 10 KB body holds 5000) overflows the stack.
 */
export const JSON_OBJECT_MAX_DEPTH = 32;
// Whether the value nests objects or arrays deeper than `max`; iterative.
const nestsDeeperThan = (value: unknown, max: number): boolean => {
  if (value === null || typeof value !== "object") return false;
  const values: unknown[] = [value];
  const depths: number[] = [0];
  while (values.length > 0) {
    const next = values.pop();
    const depth = depths.pop()!;
    if (next === null || typeof next !== "object") continue;
    const childDepth = depth + 1;
    if (childDepth > max) return true;
    if (Array.isArray(next)) {
      for (let i = 0; i < next.length; i++) {
        const item = next[i];
        if (item !== null && typeof item === "object") {
          values.push(item);
          depths.push(childDepth);
        }
      }
    } else {
      const record = next as Record<string, unknown>;
      for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        const item = record[key];
        if (item !== null && typeof item === "object") {
          values.push(item);
          depths.push(childDepth);
        }
      }
    }
  }
  return false;
};
/** True when the value nests deeper than the cap or serializes to more than 10KB, measured as transmitted (UTF-8 bytes, not UTF-16 code units). */
export function exceedsJsonCap(value: unknown): boolean {
  return (
    value !== undefined &&
    (nestsDeeperThan(value, JSON_OBJECT_MAX_DEPTH) ||
      Buffer.byteLength(JSON.stringify(value), "utf8") > METADATA_MAX_BYTES)
  );
}
const withinJsonCap = (value: unknown): boolean => !exceedsJsonCap(value);
// Postgres stores no NUL in text or jsonb (22021, 22P05) and JSON/clients
// reject lone UTF-16 surrogates. Check both in a single pass over code units.
const isStorableString = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
};
/**
 * True when every string in the value, keys included, is well-formed UTF-16
 * (core's isWellFormedText) and holds no NUL: what Postgres can store and
 * every client can parse. Checked in one allocation-free traversal.
 */
export const isStorableText = (value: unknown): boolean => {
  if (typeof value === "string") return isStorableString(value);
  if (value === null || typeof value !== "object") return true;
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === "string") {
      if (!isStorableString(next)) return false;
    } else if (Array.isArray(next)) {
      for (let i = 0; i < next.length; i++) pending.push(next[i]);
    } else if (next !== null && typeof next === "object") {
      const record = next as Record<string, unknown>;
      for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        if (!isStorableString(key)) return false;
        pending.push(record[key]);
      }
    }
  }
  return true;
};
// frameSchemas accept BIGINT ids as decimal strings and leave some fields
// optional that ClientFrame declares required; decodeFrame normalizes the ids.
export function validFrame(value: unknown): value is ClientFrame {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const frame = value as Record<string, unknown>;
  if (typeof frame["type"] !== "string") return false;
  if (!Object.hasOwn(validators, frame["type"])) return false;
  const validate = validators[frame["type"]];
  if (!validate || !validate(frame)) return false;
  // message metadata and card.action data share the 10KB serialized cap.
  return (
    withinJsonCap(frame["metadata"]) &&
    withinJsonCap(frame["data"]) &&
    isStorableText(frame)
  );
}
