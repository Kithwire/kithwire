import type { Message } from "../types/message";
import type { StreamEnd, StreamUpdate } from "../types/stream";
import { replaceAt } from "./message-order";
import {
  getStreamSnapshot,
  isStreamPlaceholder,
  parseStreamActivity,
  type StreamSnapshot,
} from "./stream-snapshot";

/** A Stream's identity: the sender that opened it, its channel and its `streamId`. */
export type StreamKey = Omit<StreamEnd, "status">;

function applySnapshot(
  snapshot: StreamSnapshot,
  update: StreamUpdate,
): StreamSnapshot | null {
  if (update.kind !== "activity")
    return { ...snapshot, [update.kind]: update.text };
  const activity = parseStreamActivity(update.text);
  return activity === null ? null : { ...snapshot, activity };
}

/**
 * Shaped like an optimistic send (`id: 0`, `clientMsgId`, pending) so the
 * final Message with `clientMsgId === streamId` confirms it in place.
 * `metadata.agent` marks the entry as a placeholder (the shape native ports
 * replay from conformance/fixtures.json); it is not an identity claim:
 * whether the sender is an Agent comes from its Participant.
 */
function createPlaceholder(
  update: StreamUpdate,
  stream: StreamSnapshot,
  at: string,
): Message {
  return {
    id: 0,
    channelId: update.channelId,
    senderId: update.senderId,
    type: "text",
    content: stream.text ?? "",
    metadata: { agent: true, stream },
    clientMsgId: update.streamId,
    isDeleted: false,
    createdAt: at,
    updatedAt: at,
    sendingStatus: "pending",
  };
}

/**
 * Upsert the placeholder for a Stream snapshot received at `at`. A snapshot
 * for an id that is not the sender's live placeholder (a final Message, a
 * pending send, another sender's Stream) is ignored.
 */
export function applyStreamUpdate(
  messages: Message[],
  update: StreamUpdate,
  at: string,
): Message[] {
  const index = messages.findIndex(
    (message) =>
      message.channelId === update.channelId &&
      message.clientMsgId === update.streamId,
  );
  const existing = messages[index];
  if (existing === undefined) {
    const stream = applySnapshot({}, update);
    return stream
      ? [...messages, createPlaceholder(update, stream, at)]
      : messages;
  }
  if (!isStreamPlaceholder(existing) || existing.senderId !== update.senderId)
    return messages;
  const stream = applySnapshot(getStreamSnapshot(existing) ?? {}, update);
  if (stream === null) return messages;
  return replaceAt(messages, index, {
    ...existing,
    content: stream.text ?? "",
    metadata: { ...existing.metadata, stream },
    updatedAt: at,
  });
}

/** Drop the placeholder of a Stream that ended or expired; only its sender's ending counts. */
export function endStream(messages: Message[], stream: StreamKey): Message[] {
  const next = messages.filter(
    (message) =>
      !(
        isStreamPlaceholder(message) &&
        message.channelId === stream.channelId &&
        message.clientMsgId === stream.streamId &&
        message.senderId === stream.senderId
      ),
  );
  return next.length === messages.length ? messages : next;
}

/** Drop every live placeholder; optimistic sends and confirmed Messages stay. */
export function clearStreams(messages: Message[]): Message[] {
  const next = messages.filter((message) => !isStreamPlaceholder(message));
  return next.length === messages.length ? messages : next;
}
