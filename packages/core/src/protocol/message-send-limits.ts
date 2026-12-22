import { SENDABLE_MESSAGE_TYPES } from "../types/message";
import type { MessageSendFrame } from "./frames";
import {
  CLIENT_FRAME_MAX_BYTES,
  CUSTOM_TYPE_MAX,
  MESSAGE_CONTENT_MAX,
  METADATA_MAX_BYTES,
  METADATA_MAX_DEPTH,
  REF_MAX,
} from "./limits";
import { WIRE_ID_PATTERN } from "./message-id";
import { UUID_RE } from "./validation";
import { isWellFormedText } from "./well-formed-text";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** UTF-8 length of a string, counted without TextEncoder. */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      // A surrogate pair is one 4-byte character; a lone surrogate, 3 bytes.
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

// Whether `value` nests objects or arrays deeper than `max`; iterative, as the gateway's.
function nestsDeeperThan(value: unknown, max: number): boolean {
  const pending: Array<[unknown, number]> = [[value, 0]];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const [next, depth] = entry;
    if (next === null || typeof next !== "object") continue;
    if (depth + 1 > max) return true;
    for (const item of Object.values(next)) pending.push([item, depth + 1]);
  }
  return false;
}

// Whether any string in the value, keys included, holds a NUL: Postgres stores none.
function containsNul(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === "string") {
      if (next.includes("\u0000")) return true;
    } else if (next !== null && typeof next === "object")
      for (const [key, item] of Object.entries(next)) pending.push(key, item);
  }
  return false;
}

/** The value as JSON, or undefined when JSON cannot carry it (a BigInt, a cycle). */
function serialized(value: unknown): string | undefined {
  try {
    const json: unknown = JSON.stringify(value);
    return typeof json === "string" ? json : undefined;
  } catch {
    return undefined;
  }
}

// The gateway's message.send fields; its schema refuses any other.
const FIELDS = new Set([
  "type",
  "ref",
  "channel_id",
  "client_msg_id",
  "msg_type",
  "content",
  "metadata",
  "custom_type",
  "parent_id",
  "attachments",
]);
const WIRE_ID = new RegExp(WIRE_ID_PATTERN);
const FILES_OVER_REST =
  "File messages and attachments are sent with REST POST /channels/:id/messages";

// JSON Schema's minLength and maxLength count code points, as the gateway's Ajv does.
function isText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" && value.length > 0 && [...value].length <= max
  );
}

function isWireId(value: unknown): boolean {
  if (typeof value === "string") return WIRE_ID.test(value);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isUuid(value: unknown): boolean {
  return typeof value === "string" && UUID_RE.test(value);
}

function identityProblem(frame: Record<string, unknown>): string | undefined {
  // JSON leaves out a field whose value is undefined.
  const unknown = Object.keys(frame).find(
    (key) => frame[key] !== undefined && !FIELDS.has(key),
  );
  if (unknown !== undefined) return `${unknown} is not a message.send field`;
  if (!isText(frame["ref"], REF_MAX))
    return `ref must hold 1 to ${REF_MAX} characters`;
  if (!isUuid(frame["channel_id"]) || !isUuid(frame["client_msg_id"]))
    return "channel_id and client_msg_id must be UUIDs";
  if (frame["parent_id"] !== undefined && !isWireId(frame["parent_id"]))
    return "parent_id must be a message id";
  return undefined;
}

const carriesFiles = (attachments: unknown): boolean =>
  attachments !== undefined &&
  !(Array.isArray(attachments) && attachments.length === 0);

function bodyProblem(frame: Record<string, unknown>): string | undefined {
  const { content, custom_type: customType } = frame;
  // The gateway reads a send without msg_type as text, without content as empty.
  // Only a missing msg_type is text: the gateway refuses a null one.
  const type = frame["msg_type"] === undefined ? "text" : frame["msg_type"];
  if (!SENDABLE_MESSAGE_TYPES.some((sendable) => sendable === type))
    return "msg_type is not one a client sends";
  if (type === "file" || carriesFiles(frame["attachments"]))
    return FILES_OVER_REST;
  if (content !== undefined && typeof content !== "string")
    return "content must be a string";
  if (type === "text" && !content) return "Text messages must have content";
  if ((content ?? "").length > MESSAGE_CONTENT_MAX)
    return `Content exceeds ${MESSAGE_CONTENT_MAX} characters`;
  if (customType !== undefined && !isText(customType, CUSTOM_TYPE_MAX))
    return `custom_type must hold 1 to ${CUSTOM_TYPE_MAX} characters`;
  return undefined;
}

function metadataProblem(metadata: unknown): string | undefined {
  if (metadata === undefined) return undefined;
  if (!isRecord(metadata)) return "metadata must be an object";
  if (Object.hasOwn(metadata, "_actions"))
    return "metadata._actions is reserved";
  if (nestsDeeperThan(metadata, METADATA_MAX_DEPTH))
    return `metadata nests deeper than ${METADATA_MAX_DEPTH} levels`;
  if (utf8Bytes(JSON.stringify(metadata)) > METADATA_MAX_BYTES)
    return `metadata exceeds ${METADATA_MAX_BYTES} bytes`;
  return undefined;
}

/** A send as JSON carries it, or why the gateway would refuse it. */
export type MessageSendCheck =
  | { frame: MessageSendFrame; problem?: undefined }
  | { problem: string };

/**
 * Takes the send as JSON carries it (JSON leaves out undefined values and
 * sends what toJSON answers) and holds that to every rule of the gateway's
 * it can check: its schema (known fields, UUID ids, a message id as
 * `parent_id`, `ref` and `custom_type` lengths in code points), its body
 * rules (a send without `msg_type` is text, files go over REST, text needs
 * content, content within 5,000 UTF-16 units, the metadata cap and its
 * reserved `_actions` key), storable text (well-formed, no NUL) and the
 * frame's size. What it answers is the frame to store and send: new sends
 * and restored ones are held to the same rule, so nothing is stored that no
 * run could send.
 */
export function checkMessageSend(value: unknown): MessageSendCheck {
  const json = serialized(value);
  if (json === undefined) return { problem: "The send must be JSON" };
  const frame: unknown = JSON.parse(json);
  if (!isRecord(frame) || frame["type"] !== "message.send")
    return { problem: "Not a message.send frame" };
  const problem =
    identityProblem(frame) ??
    bodyProblem(frame) ??
    metadataProblem(frame["metadata"]);
  if (problem) return { problem };
  if (!isWellFormedText(frame) || containsNul(frame))
    return { problem: "Text must be well-formed and hold no NUL" };
  if (utf8Bytes(json) > CLIENT_FRAME_MAX_BYTES)
    return { problem: `Frame exceeds ${CLIENT_FRAME_MAX_BYTES} bytes` };
  return { frame: frame as unknown as MessageSendFrame };
}

/** Why the gateway would refuse this send, or undefined: see checkMessageSend. */
export function messageSendProblem(value: unknown): string | undefined {
  return checkMessageSend(value).problem;
}
