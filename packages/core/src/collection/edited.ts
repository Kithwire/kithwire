import type { Message } from "../types/message";

/**
 * A confirmed text Message was edited when its timestamps differ. Holds only
 * because an acknowledgement sets `updatedAt` to the server's `createdAt`
 * (`acknowledgeSend` in send-transitions.ts).
 */
export function isEdited(message: Message): boolean {
  return (
    message.type === "text" &&
    message.sendingStatus === "sent" &&
    message.updatedAt !== message.createdAt
  );
}
