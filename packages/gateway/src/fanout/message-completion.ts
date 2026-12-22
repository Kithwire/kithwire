import { Effect, Option } from "effect";
import { MessageRepository } from "../db/messages";
import {
  type CompleteMessage,
  insertedFromRow,
  updatedFromRow,
} from "./message-frames";
import type { MessageInserted, MessageUpdated } from "./notification-payloads";

// Migration 010 truncates content/metadata above its UTF-8 byte guard;
// complete those payloads from the committed message row.
export const makeMessageCompletion = Effect.gen(function* () {
  const messages = yield* MessageRepository;

  const reread = Effect.fnUntraced(function* (messageId: number) {
    const row = yield* messages.getById(messageId);
    if (Option.isNone(row))
      yield* Effect.logWarning(
        "Message of a truncated NOTIFY payload no longer exists; not delivered",
      ).pipe(Effect.annotateLogs({ messageId }));
    return row;
  });

  const inserted = Effect.fnUntraced(function* (notification: MessageInserted) {
    if (!notification.truncated)
      return Option.some<CompleteMessage>({
        message: notification,
        files: undefined,
      });
    return Option.map(
      yield* reread(notification.id),
      (row): CompleteMessage => ({
        message: insertedFromRow(row, notification.channel_type),
        files: row.attachments,
      }),
    );
  });

  const updated = Effect.fnUntraced(function* (notification: MessageUpdated) {
    return notification.truncated
      ? Option.map(yield* reread(notification.id), updatedFromRow)
      : Option.some(notification);
  });

  return { inserted, updated };
});
