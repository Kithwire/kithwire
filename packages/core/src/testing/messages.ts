import type { Message } from "../types/message";

/** A confirmed text message in "ch1" from "u1"; `id` also names its clientMsgId. */
export function makeMessage(
  id: number,
  overrides: Partial<Message> = {},
): Message {
  return {
    id,
    channelId: "ch1",
    senderId: "u1",
    type: "text",
    content: `message ${id}`,
    metadata: {},
    clientMsgId: `client-${id}`,
    isDeleted: false,
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

/** Let settled promises run their callbacks. */
export async function flush(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
}
