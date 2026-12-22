import type { Message, SendingStatus } from "../types/message";
import { isUnconfirmed, orderMessages, replaceAt } from "./message-order";
import { isStreamPlaceholder } from "./stream-snapshot";

/** This client's own optimistic send with `clientMsgId` (never a Stream placeholder). */
function findOwnSend(
  messages: Message[],
  clientMsgId: string,
  unconfirmedOnly: boolean,
): number {
  return messages.findIndex(
    (message) =>
      message.clientMsgId === clientMsgId &&
      !isStreamPlaceholder(message) &&
      (!unconfirmedOnly || isUnconfirmed(message)),
  );
}

export function addPendingSend(messages: Message[], local: Message): Message[] {
  return [...messages, local];
}

/**
 * Confirm an optimistic send. `updatedAt` takes the server's `createdAt`, the
 * value the gateway stores for both, so an unedited Message never reads as
 * edited. An entry the server copy already confirmed is left alone.
 */
export function acknowledgeSend(
  messages: Message[],
  clientMsgId: string,
  id: number,
  createdAt: string,
): Message[] {
  const index = findOwnSend(messages, clientMsgId, true);
  const pending = messages[index];
  if (!pending) return messages;
  const confirmed: Message = {
    ...pending,
    id,
    createdAt,
    updatedAt: createdAt,
    sendingStatus: "sent",
  };
  return orderMessages(replaceAt(messages, index, confirmed));
}

export function setSendingStatus(
  messages: Message[],
  clientMsgId: string,
  sendingStatus: SendingStatus,
): Message[] {
  const index = findOwnSend(messages, clientMsgId, false);
  const message = messages[index];
  if (!message) return messages;
  return replaceAt(messages, index, { ...message, sendingStatus });
}
