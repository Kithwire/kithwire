import {
  STREAM_ACTIVITY_STATUSES,
  type StreamActivityItem,
} from "../protocol/frames";
import type { Message } from "../types/message";
import type { ConnectionState } from "../transport/types";

/**
 * Live value of an Agent Stream, stored under `metadata.stream` on its
 * placeholder Message. Each Kind holds the latest full snapshot, never a delta
 * ().
 */
export interface StreamSnapshot {
  text?: string;
  reasoning?: string;
  activity?: StreamActivityItem[];
}

const ACTIVITY_STATUSES: ReadonlySet<unknown> = new Set(
  STREAM_ACTIVITY_STATUSES,
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One activity item, as the gateway's `streamActivity` schema (validation/schemas.ts) accepts it. */
export function isStreamActivityItem(
  value: unknown,
): value is StreamActivityItem {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["label"] === "string" &&
    ACTIVITY_STATUSES.has(value["status"]) &&
    (value["tool_call_id"] === undefined ||
      typeof value["tool_call_id"] === "string")
  );
}

export function isStreamActivityItems(
  value: unknown,
): value is StreamActivityItem[] {
  return Array.isArray(value) && value.every(isStreamActivityItem);
}

/** Parse an `activity` snapshot; `null` when it is not JSON or not a valid item array. */
export function parseStreamActivity(text: string): StreamActivityItem[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return isStreamActivityItems(parsed) ? parsed : null;
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

/** The snapshot under `metadata.stream`, or `undefined` when absent or malformed. */
export function getStreamSnapshot(
  message: Message,
): StreamSnapshot | undefined {
  const stream = message.metadata["stream"];
  if (!isRecord(stream)) return undefined;
  const valid =
    isOptionalString(stream["text"]) &&
    isOptionalString(stream["reasoning"]) &&
    (stream["activity"] === undefined ||
      isStreamActivityItems(stream["activity"]));
  return valid ? (stream as StreamSnapshot) : undefined;
}

/** A live Stream placeholder: unconfirmed, flagged by the reducer, carrying a snapshot. */
export function isStreamPlaceholder(message: Message): boolean {
  return (
    message.id === 0 &&
    message.metadata["agent"] === true &&
    getStreamSnapshot(message) !== undefined
  );
}

/** The live placeholders of one channel. */
export function selectActiveStreams(
  messages: Message[],
  channelId: string,
): Message[] {
  return messages.filter(
    (message) =>
      message.channelId === channelId && isStreamPlaceholder(message),
  );
}

/**
 * Placeholders cannot be kept current without a socket, and `stream.ended`
 * is never replayed after one, so they go whenever the state is not `connected`.
 */
export function shouldClearStreams(state: ConnectionState): boolean {
  return state !== "connected";
}
