import { useCallback, useEffect, useState } from "react";
import {
  isHttpUrl,
  isUsableAttachmentUrl,
  type Attachment,
  type Message,
} from "@kithwire/chat-core";
import { useLocalization } from "../../../localization/provider";
import { useOptionalKithwireChatContext } from "../../../providers/KithwireChatProvider";

/**
 * The signed URL of one attachment, re-signed through the provider when it
 * has expired or failed to load. Follows the message when it is replaced.
 */
export function useAttachmentUrl(message: Message, attachment: Attachment) {
  const strings = useLocalization();
  const ctx = useOptionalKithwireChatContext();
  const [url, setUrl] = useState(attachment.url);
  useEffect(() => setUrl(attachment.url), [attachment.url]);

  const isUsable = useCallback(
    (value: string | undefined): value is string =>
      ctx
        ? ctx.attachmentUrls.isUsable(value)
        : isUsableAttachmentUrl(value, Date.now()),
    [ctx],
  );

  /** Fetch fresh signed URLs; `force` bypasses the provider's reuse window. */
  const refresh = useCallback(
    async (force = true): Promise<string> => {
      if (!ctx || message.id <= 0)
        throw new Error(strings.RETRY_PROVIDER_REQUIRED);
      const fresh = await ctx.attachmentUrls.refresh(message, force);
      const next = fresh?.attachments?.find(
        (item) => item.storageKey === attachment.storageKey,
      )?.url;
      if (!isUsable(next)) throw new Error(strings.FILE_RETRY_ERROR);
      setUrl(next);
      return next;
    },
    [ctx, message, attachment.storageKey, isUsable, strings],
  );

  /** A URL that can be opened now: the current one, or a re-signed one. */
  const usableUrl = useCallback(
    (failedToLoad: boolean) =>
      isUsable(url) && !failedToLoad
        ? Promise.resolve(url)
        : refresh(failedToLoad),
    [isUsable, url, refresh],
  );

  // Message data is untrusted: only an http(s) URL is ever rendered.
  return { url: isHttpUrl(url) ? url : undefined, refresh, usableUrl };
}
