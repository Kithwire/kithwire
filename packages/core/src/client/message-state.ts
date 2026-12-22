import type { SendingStatus } from "../types/message";

export type MessageStateEvent = "ack" | "timeout" | "retry";

const transitions: Record<
  SendingStatus,
  Partial<Record<MessageStateEvent, SendingStatus>>
> = {
  pending: {
    ack: "sent",
    timeout: "failed",
  },
  sent: {},
  failed: {
    retry: "pending",
  },
};

export function nextMessageState(
  current: SendingStatus,
  event: MessageStateEvent,
): SendingStatus {
  const row = transitions[current];
  // The table is a plain object: an inherited key such as "constructor" is no event.
  return Object.prototype.hasOwnProperty.call(row, event)
    ? (row[event] ?? current)
    : current;
}
