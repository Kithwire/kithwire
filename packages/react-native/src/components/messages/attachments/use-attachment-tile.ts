import { useState } from "react";
import type { Attachment, Message } from "@kithwire/chat-core";
import { useLocalization } from "../../../localization/provider";
import { useAttachmentUrl } from "./use-attachment-url";

/** Whether an inline image preview has loaded. */
export type PreviewState = "loading" | "ready" | "failed";

/** State and actions of one attachment tile: opening it and retrying its preview. */
export function useAttachmentTile(message: Message, attachment: Attachment) {
  const strings = useLocalization();
  const { url, refresh, usableUrl } = useAttachmentUrl(message, attachment);
  const [preview, setPreview] = useState<PreviewState>("loading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function openTile() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await usableUrl(preview === "failed");
      setOpen(true);
    } catch {
      setError(strings.OPEN_FILE_ERROR);
    } finally {
      setBusy(false);
    }
  }

  async function retryPreview() {
    setPreview("loading");
    setError(null);
    try {
      await refresh();
    } catch {
      setError(strings.FILE_RETRY_ERROR);
      setPreview("failed");
    }
  }

  return {
    url,
    refresh,
    usableUrl,
    preview: url === undefined ? ("failed" as const) : preview,
    setPreview,
    busy,
    error,
    open,
    close: () => setOpen(false),
    openTile,
    retryPreview,
  };
}
