import { Effect } from "effect";
import { type AttachmentRow, AttachmentRepository } from "../db/attachments";
import { ObjectStorage } from "../s3/object-storage";
import { type AttachmentFrame, attachmentFrame } from "./message-frames";
import type { MessageInserted } from "./notification-payloads";

// The attachments of a file message, each with a presigned download URL.
// Reading them adds a query to the fan-out path for file messages, so a
// message that was re-read from its row brings its attachments along.
// For horizontal scaling, consider carrying them in the NOTIFY payload.
export const makeAttachmentFrames = Effect.gen(function* () {
  const attachments = yield* AttachmentRepository;
  const objectStorage = yield* ObjectStorage;

  const attachmentFrames = Effect.fn("AttachmentFrames.of")(function* (
    message: MessageInserted,
    known: ReadonlyArray<AttachmentRow> | undefined,
  ) {
    if (message.type !== "file") return [];
    const rows = known ?? (yield* attachments.listByMessageId(message.id));
    return yield* Effect.forEach(
      rows,
      (row): Effect.Effect<AttachmentFrame> =>
        Effect.map(objectStorage.presignGet(row.storage_key), (url) =>
          attachmentFrame(row, url),
        ),
      { concurrency: "unbounded" },
    );
  });

  return attachmentFrames;
});
