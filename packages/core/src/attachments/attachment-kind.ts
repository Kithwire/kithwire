import type { Attachment } from "../types/message";

/** How an attachment is presented: inline image, playable video, or document. */
export type AttachmentKind = "image" | "video" | "document";

/**
 * By MIME type, case-insensitively. A row without a MIME type (older or
 * broken data the type does not admit) is a document.
 */
export function attachmentKind(
  attachment: Pick<Partial<Attachment>, "mimeType"> | undefined,
): AttachmentKind {
  const mime =
    typeof attachment?.mimeType === "string"
      ? attachment.mimeType.toLowerCase()
      : "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return "document";
}
