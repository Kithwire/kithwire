import type { Message } from "../types/message";

/**
 * Client-side hint: when `metadata.visible_to` is an array of user ids, only
 * those users render the Message. Absent or malformed values (non-array, or
 * entries that are not strings) leave the Message visible to everyone. This
 * is a rendering hint, not access control; the gateway still delivers the
 * Message to every participant.
 */
export function isVisibleTo(
  message: Message,
  currentUserId: string | undefined,
): boolean {
  const visibleTo = message.metadata["visible_to"];
  if (!Array.isArray(visibleTo)) return true;
  if (!visibleTo.every((entry) => typeof entry === "string")) return true;
  return currentUserId !== undefined && visibleTo.includes(currentUserId);
}
