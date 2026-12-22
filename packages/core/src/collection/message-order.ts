import type { Message } from "../types/message";

/** An entry the server has not confirmed yet: an optimistic send or a Stream placeholder. */
export function isUnconfirmed(message: Message): boolean {
  return message.id === 0;
}

/** Whether `candidate` is the unconfirmed entry that `confirmed` replaces. */
export function confirms(confirmed: Message, candidate: Message): boolean {
  return (
    isUnconfirmed(candidate) &&
    confirmed.clientMsgId !== "" &&
    candidate.clientMsgId === confirmed.clientMsgId &&
    candidate.senderId === confirmed.senderId
  );
}

function orderKey(message: Message): number {
  return isUnconfirmed(message) ? Number.POSITIVE_INFINITY : message.id;
}

/**
 * Confirmed messages ascend by id; unconfirmed entries follow, in arrival
 * order (`Array.prototype.sort` is stable).
 */
export function orderMessages(messages: Message[]): Message[] {
  return [...messages].sort((left, right) => {
    const a = orderKey(left);
    const b = orderKey(right);
    return a === b ? 0 : a < b ? -1 : 1;
  });
}

/** History never carries tombstones (the gateway filters them); live input that does is dropped too. */
export function withoutTombstones(messages: Message[]): Message[] {
  return messages.filter((message) => !message.isDeleted);
}

/** The `before` cursor for the next older page: the oldest confirmed id. */
export function oldestConfirmedId(messages: Message[]): number | undefined {
  return messages.find((message) => !isUnconfirmed(message))?.id;
}

export function replaceAt(
  messages: Message[],
  index: number,
  message: Message,
): Message[] {
  return [...messages.slice(0, index), message, ...messages.slice(index + 1)];
}
