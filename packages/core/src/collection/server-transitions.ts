import { reconcileRecoveryMessages } from "../client/reconcile-recovery";
import type { CardActionEvent } from "../types/card";
import type { Message, MessagesRefresh } from "../types/message";
import { appendCardAction } from "./card-actions";
import {
  isUnconfirmed,
  orderMessages,
  replaceAt,
  withoutTombstones,
} from "./message-order";

/** The edit carried by `message.updated`. */
export interface MessageEdit {
  id: number;
  content: string;
  metadata: Record<string, unknown>;
  updatedAt: string;
}

function sendKey(message: Message): string | undefined {
  return message.clientMsgId
    ? `${message.senderId}\u0000${message.clientMsgId}`
    : undefined;
}

/**
 * A server Message confirms the entry its sender created under the same
 * `clientMsgId` (an optimistic send or a Stream placeholder) and is dropped
 * when that entry is already confirmed. The sender must match: a member must
 * not take over another member's pending send or an Agent's Stream by reusing
 * its id.
 */
function insertOrdered(messages: Message[], message: Message): Message[] {
  if (isUnconfirmed(message)) return [...messages, message];
  // Common case: confirmed message arrives with id strictly after all confirmed messages.
  let firstUnconfirmed = messages.length;
  while (
    firstUnconfirmed > 0 &&
    isUnconfirmed(messages[firstUnconfirmed - 1]!)
  ) {
    firstUnconfirmed--;
  }
  const lastConfirmed =
    firstUnconfirmed > 0 ? messages[firstUnconfirmed - 1] : undefined;
  if (!lastConfirmed || lastConfirmed.id < message.id) {
    if (firstUnconfirmed === messages.length) return [...messages, message];
    return [
      ...messages.slice(0, firstUnconfirmed),
      message,
      ...messages.slice(firstUnconfirmed),
    ];
  }
  return orderMessages([...messages, message]);
}

export function receiveMessage(
  messages: Message[],
  message: Message,
): Message[] {
  if (message.isDeleted) return messages;
  if (messages.some((existing) => existing.id === message.id)) return messages;
  const key = sendKey(message);
  const index =
    key === undefined
      ? -1
      : messages.findIndex((existing) => sendKey(existing) === key);
  const existing = messages[index];
  if (existing && !isUnconfirmed(existing)) return messages;
  if (existing) {
    const without = [...messages.slice(0, index), ...messages.slice(index + 1)];
    return insertOrdered(without, message);
  }
  return insertOrdered(messages, message);
}

export function applyEdit(messages: Message[], edit: MessageEdit): Message[] {
  const index = messages.findIndex(
    (message) => !isUnconfirmed(message) && message.id === edit.id,
  );
  const message = messages[index];
  if (!message) return messages;
  return replaceAt(messages, index, {
    ...message,
    content: edit.content,
    metadata: edit.metadata,
    updatedAt: edit.updatedAt,
  });
}

export function removeMessage(messages: Message[], id: number): Message[] {
  const next = messages.filter(
    (message) => isUnconfirmed(message) || message.id !== id,
  );
  return next.length === messages.length ? messages : next;
}

/** Older history goes in front; entries already present (by id or send key) are skipped. */
export function prependHistory(
  messages: Message[],
  older: Message[],
): Message[] {
  const ids = new Set(messages.map((message) => message.id));
  const sends = new Set(messages.map(sendKey));
  const fresh = withoutTombstones(older).filter((message) => {
    const key = sendKey(message);
    if (ids.has(message.id) || (key !== undefined && sends.has(key)))
      return false;
    ids.add(message.id);
    sends.add(key);
    return true;
  });
  return fresh.length === 0 ? messages : orderMessages([...fresh, ...messages]);
}

export function applyRefresh(
  messages: Message[],
  refresh: MessagesRefresh,
): Message[] {
  return reconcileRecoveryMessages(messages, {
    ...refresh,
    messages: withoutTombstones(refresh.messages),
  });
}

export function recordCardAction(
  messages: Message[],
  event: CardActionEvent,
): Message[] {
  const index = messages.findIndex(
    (message) =>
      message.channelId === event.channelId && message.id === event.messageId,
  );
  const message = messages[index];
  const answered = message && appendCardAction(message, event);
  return answered ? replaceAt(messages, index, answered) : messages;
}
