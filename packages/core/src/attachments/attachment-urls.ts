import { RequestSupersededError } from "../client/errors";
import type { ChatClient } from "../client/types";
import type { Message } from "../types/message";
import { parseWebUrl } from "../url/web-url";

/** A signed URL this close to expiry is treated as already expired. */
const EXPIRY_MARGIN_MS = 5_000;
const AMZ_DATE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

/**
 * Whether an attachment URL can be shown or opened at `nowMs`: an
 * unambiguous http(s) URL whose S3 presignature (if any) has not expired.
 */
export function isUsableAttachmentUrl(
  value: string | undefined,
  nowMs: number,
): value is string {
  const url = parseWebUrl(value);
  if (!url) return false;
  const query = url.href.split("#")[0]?.split("?")[1];
  if (query === undefined) return true;
  const params = new URLSearchParams(query);
  const date = params.get("X-Amz-Date");
  const expires = params.get("X-Amz-Expires");
  if (!date || !expires) return true;
  const signedAt = Date.parse(date.replace(AMZ_DATE, "$1-$2-$3T$4:$5:$6Z"));
  return (
    Number.isFinite(signedAt) &&
    signedAt + Number(expires) * 1000 > nowMs + EXPIRY_MARGIN_MS
  );
}

export interface AttachmentUrlsOptions {
  /**
   * With `identityEpoch`, nothing re-signed for one signed-in identity is
   * handed to the next.
   */
  client: Pick<ChatClient, "getMessages"> &
    Partial<Pick<ChatClient, "identityEpoch">>;
  now: () => number;
  /** How long a re-signed message is reused before fetching again. */
  reuseMs?: number;
  /** Re-signed messages kept, oldest dropped first. */
  capacity?: number;
}

/** Re-signs attachment URLs; one instance per chat provider. */
export interface AttachmentUrls {
  isUsable(value: string | undefined): value is string;
  /**
   * Fetch `message` again for fresh signed URLs. Concurrent calls for one
   * message share a request; `force` skips the reuse window. Rejects with
   * RequestSupersededError when the signed-in identity ended meanwhile.
   */
  refresh(message: Message, force?: boolean): Promise<Message | undefined>;
}

export function createAttachmentUrls({
  client,
  now,
  reuseMs = 60_000,
  capacity = 50,
}: AttachmentUrlsOptions): AttachmentUrls {
  const inFlight = new Map<string, Promise<Message | undefined>>();
  const resigned = new Map<string, { message: Message; at: number }>();
  let epoch = client.identityEpoch;
  /** A signed URL is a grant to the identity that asked: none outlives it. */
  const forgetEndedIdentity = () => {
    if (client.identityEpoch === epoch) return;
    epoch = client.identityEpoch;
    inFlight.clear();
    resigned.clear();
  };
  const isUsable = (value: string | undefined): value is string =>
    isUsableAttachmentUrl(value, now());
  const isReusable = (entry: { message: Message; at: number } | undefined) =>
    entry !== undefined &&
    now() - entry.at < reuseMs &&
    (entry.message.attachments?.length ?? 0) > 0 &&
    (entry.message.attachments ?? []).every((item) => isUsable(item.url));
  const remember = (key: string, message: Message) => {
    resigned.delete(key);
    resigned.set(key, { message, at: now() });
    const oldest = resigned.keys().next();
    if (resigned.size > capacity && !oldest.done) resigned.delete(oldest.value);
  };

  return {
    isUsable,
    refresh(message, force = false) {
      forgetEndedIdentity();
      const asked = epoch;
      const key = `${message.channelId}:${message.id}`;
      const saved = resigned.get(key);
      if (!force && saved && isReusable(saved))
        return Promise.resolve(saved.message);
      const pending = inFlight.get(key);
      if (pending) return pending;
      // The gateway's before cursor is exclusive: id + 1 includes exactly this message.
      const request = client
        .getMessages(message.channelId, { before: message.id + 1, limit: 1 })
        .then((page) => {
          // A URL signed for the identity that asked is nobody else's.
          if (asked !== client.identityEpoch)
            throw new RequestSupersededError();
          const fresh = page.messages.find((item) => item.id === message.id);
          if (fresh) remember(key, fresh);
          return fresh;
        })
        .finally(() => {
          if (inFlight.get(key) === request) inFlight.delete(key);
        });
      inFlight.set(key, request);
      return request;
    },
  };
}
