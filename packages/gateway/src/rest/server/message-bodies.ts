import { Effect } from "effect";
import type { AttachmentRow } from "../../db/attachments";
import type { MessageWithAttachments } from "../../db/message-row";
import type { MessageBody } from "../api/messages-api";
import { ObjectStorage } from "../../s3/object-storage";

// Each attachment with a presigned download URL (local HMAC work, no network
// call, valid for PRESIGNED_URL_TTL_SECONDS). A client that caches messages
// should re-fetch them once the URL has expired.
export const makeMessageBodies = Effect.gen(function* () {
  const objectStorage = yield* ObjectStorage;

  const withDownloadUrls = Effect.fnUntraced(function* (
    files: ReadonlyArray<AttachmentRow>,
  ) {
    return yield* Effect.forEach(
      files,
      (file) =>
        Effect.map(objectStorage.presignGet(file.storage_key), (url) => ({
          ...file,
          url,
        })),
      { concurrency: "unbounded" },
    );
  });

  const withMessageDownloadUrls = Effect.fnUntraced(function* (
    messages: ReadonlyArray<MessageWithAttachments>,
  ) {
    let hasAttachments = false;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i]!.attachments.length > 0) {
        hasAttachments = true;
        break;
      }
    }
    if (!hasAttachments) {
      return messages as unknown as Array<typeof MessageBody.Type>;
    }
    const enriched = new Map<number, typeof MessageBody.Type>();
    yield* Effect.forEach(
      messages.filter((message) => message.attachments.length > 0),
      (message) =>
        Effect.map(withDownloadUrls(message.attachments), (attachments) => {
          enriched.set(message.id, { ...message, attachments });
        }),
      { concurrency: "unbounded", discard: true },
    );
    return messages.map(
      (message) => enriched.get(message.id) ?? { ...message, attachments: [] },
    );
  });

  return { withDownloadUrls, withMessageDownloadUrls };
});
