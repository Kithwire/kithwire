import type { Message } from "@kithwire/chat-core";
import { useLocalization } from "../../localization/provider";
import { AttachmentTile } from "./attachments/AttachmentTile";

/** A file message: its caption (unless it only repeats a file name) and one tile per attachment. */
export function AttachmentMessage({ message }: { message: Message }) {
  const strings = useLocalization();
  const attachments = message.attachments ?? [];
  const caption =
    message.content && !attachments.some((a) => a.fileName === message.content);
  return (
    <div
      data-testid="attachment-message"
      className={"kithwire-message-content-attachment-message-1"}
    >
      {caption && <div>{message.content}</div>}
      {attachments.length === 0 && (
        <div className={"kithwire-message-content-attachment-message-2"}>
          {strings.FILE_UNAVAILABLE}
        </div>
      )}
      {attachments.map((a, index) => (
        // A message's attachments never reorder; the storage key alone may
        // be missing or repeated in broken rows.
        <AttachmentTile
          key={`${index}:${a.storageKey}`}
          attachment={a}
          message={message}
        />
      ))}
    </div>
  );
}
