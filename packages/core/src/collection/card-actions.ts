import type { CardActionRecordWire } from "../protocol/frames";
import type { CardActionEvent } from "../types/card";
import type { Message } from "../types/message";

function isSameRecord(entry: unknown, event: CardActionEvent): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  return record["user_id"] === event.userId && record["at"] === event.at;
}

/**
 * Append a `card.actioned` event to the card's reserved `metadata._actions`,
 * in wire shape, ahead of the authoritative `message.updated`. Returns null
 * when the same `user_id` + `at` entry is already recorded.
 */
export function appendCardAction(
  message: Message,
  event: CardActionEvent,
): Message | null {
  const raw = message.metadata["_actions"];
  const existing: unknown[] = Array.isArray(raw) ? raw : [];
  if (existing.some((entry) => isSameRecord(entry, event))) return null;
  const record: CardActionRecordWire = {
    user_id: event.userId,
    action: event.action,
    data: event.data,
    at: event.at,
  };
  return {
    ...message,
    metadata: { ...message.metadata, _actions: [...existing, record] },
  };
}
