import { appendCardAction } from "../collection/card-actions";
import {
  confirms,
  isUnconfirmed,
  orderMessages,
} from "../collection/message-order";
import type { Message, MessageUpdate, MessagesRefresh } from "../types/message";

function overlayLiveDeltas(
  message: Message,
  updates: Map<number, MessageUpdate>,
  refresh: MessagesRefresh,
): Message {
  const update = updates.get(message.id);
  let next = update
    ? {
        ...message,
        content: update.content,
        metadata: update.metadata,
        updatedAt: update.updatedAt,
      }
    : message;
  for (const event of refresh.cardActions) {
    if (event.messageId === message.id)
      next = appendCardAction(next, event) ?? next;
  }
  return next;
}

/** Reconcile the bounded latest window without replacing newer live changes. */
export function reconcileRecoveryMessages(
  current: Message[],
  refresh: MessagesRefresh,
): Message[] {
  const protectedIds = new Set(refresh.protectedIds);
  const deletedIds = new Set(refresh.deletedIds);
  const updates = new Map(refresh.updates.map((update) => [update.id, update]));
  const preciseIds = new Set([
    ...updates.keys(),
    ...refresh.cardActions.map((event) => event.messageId),
  ]);

  const latest = new Map(
    refresh.messages.map((message) => [message.id, message]),
  );
  const oldest = Math.min(...latest.keys());
  const next = current
    .filter((message) => {
      if (message.channelId !== refresh.channelId) return true;
      if (deletedIds.has(message.id)) return false;
      if (isUnconfirmed(message))
        return !refresh.messages.some((page) => confirms(page, message));
      if (protectedIds.has(message.id)) return true;
      return latest.has(message.id) || (refresh.hasMore && message.id < oldest);
    })
    .map((message) =>
      message.channelId !== refresh.channelId
        ? message
        : overlayLiveDeltas(
            protectedIds.has(message.id) && !preciseIds.has(message.id)
              ? message
              : (latest.get(message.id) ?? message),
            updates,
            refresh,
          ),
    );
  const present = new Set(
    next
      .filter((message) => message.channelId === refresh.channelId)
      .map((message) => message.id),
  );
  for (const message of refresh.messages) {
    // A delete received during the fetch must stay deleted.
    if (present.has(message.id) || deletedIds.has(message.id)) continue;
    present.add(message.id);
    next.push(overlayLiveDeltas(message, updates, refresh));
  }
  return orderMessages(next);
}
