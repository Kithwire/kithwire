import {
  type AttachmentKind,
  attachmentKind,
} from "../attachments/attachment-kind";
import type { Message } from "../types/message";

export type ResolvedMessageType =
  | "text"
  | "file"
  | "file.image"
  | "file.video"
  | "system"
  | "custom"
  /** A type this client does not know (a newer gateway, a corrupt cache). */
  | "unknown";

/** The renderer a message needs: its type, with files split by MIME type. */
export function getMessageType(message: Message): ResolvedMessageType {
  switch (message.type) {
    case "text":
    case "system":
    case "custom":
      return message.type;
    case "file":
      return FILE_TYPE_BY_KIND[attachmentKind(message.attachments?.[0])];
    default:
      return "unknown";
  }
}

const FILE_TYPE_BY_KIND: Record<AttachmentKind, ResolvedMessageType> = {
  image: "file.image",
  video: "file.video",
  document: "file",
};
