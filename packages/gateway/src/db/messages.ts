import { OutboxWake } from "../fanout/outbox-wake";
import { ReadDatabase } from "./postgres-client";
import { MESSAGE_PAGE_MAX } from "@kithwire/chat-core";
import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { attachmentQueries } from "./attachments";
import { uploadAttachmentQueries } from "./upload-reservation-queries";
import {
  type CardActionRecord,
  type MessagePage,
  type MessageUpdates,
  messageReadQueries,
  messageWriteQueries,
  type NewMessage,
  type SyncCursor,
} from "./message-queries";
import {
  DEFAULT_PAGE_SIZE,
  pageOf,
  SYNC_BATCH_SIZE,
  syncBatches,
  withAttachments,
} from "./message-batches";
import type {
  MessageBatch,
  MessageRow,
  MessageWithAttachments,
} from "./message-row";
import {
  repositoryCall,
  type UnexpectedDatabaseFailure,
} from "./repository-call";
import { Metrics } from "../observability/metrics";
import { makeMessageSearch, type SearchTimedOut } from "./message-search";

export { DEFAULT_PAGE_SIZE } from "./message-batches";

// (channel_id, sender_id, client_msg_id) is the only unique key an insert can
// violate (sql/007), so any unique violation on insert is the sender's retry.
export class DuplicateClientMsgId extends Schema.TaggedError<DuplicateClientMsgId>()(
  "DuplicateClientMsgId",
  { clientMsgId: Schema.String },
) {}

// An upload a file message names, the copy the gateway made of it for this
// message, and the name the attachment is shown under.
export interface AttachedUpload {
  readonly storageKey: string;
  readonly copyKey: string;
  readonly fileName: string;
}

// Who attaches the uploads.
export interface UploadClaim {
  readonly applicationId: string;
  readonly userId: string;
}

// The reservation of `storageKey` could not be consumed for the message: it
// is unknown, another user's or Channel's, expired, without the copy named,
// or already consumed (by an earlier message, or by a concurrent one that
// committed first). Nothing of the message is stored.
export class UploadNotAttachable extends Schema.TaggedError<UploadNotAttachable>()(
  "UploadNotAttachable",
  { storageKey: Schema.String },
) {}

// Consumes each file's reservation for the stored message. The first that
// cannot be consumed fails, which rolls the message back.
const attachUploads = (
  uploads: ReturnType<typeof uploadAttachmentQueries>,
  files: ReadonlyArray<AttachedUpload>,
  target: UploadClaim & { messageId: number; channelId: string },
) =>
  Effect.forEach(files, (file) =>
    uploads.attach({ ...file, ...target }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new UploadNotAttachable({ storageKey: file.storageKey }),
            ),
          onSome: (attachment) => Effect.succeed(attachment),
        }),
      ),
    ),
  );

const rejectDuplicate = <A, E, R>(
  self: Effect.Effect<A, E | UnexpectedDatabaseFailure, R>,
  message: NewMessage,
) =>
  Effect.catchReason(self, "SqlError", "UniqueViolation", () =>
    Effect.fail(new DuplicateClientMsgId({ clientMsgId: message.clientMsgId })),
  );

// Pages, single messages and sync.
const makeMessageReads = Effect.gen(function* () {
  const sql = yield* ReadDatabase;
  const call = repositoryCall(yield* Metrics);
  const attachments = attachmentQueries(sql);
  const queries = messageReadQueries(sql);

  const list = Effect.fn("MessageRepository.list")(function* (
    channelId: string,
    page: MessagePage,
  ) {
    const limit = Math.min(page.limit ?? DEFAULT_PAGE_SIZE, MESSAGE_PAGE_MAX);
    const request = { channelId, fetchLimit: limit + 1 };
    const fetched = page.before
      ? yield* queries.pageBefore({ ...request, cursor: page.before })
      : page.after
        ? yield* queries.pageAfter({ ...request, cursor: page.after })
        : yield* queries.pageLatest(request);
    const { rows, hasMore } = pageOf(fetched, limit, page);
    if (rows.length === 0) return { messages: [], hasMore };
    const files = yield* attachments.listByMessageIds(rows.map((m) => m.id));
    return { messages: withAttachments(rows, files), hasMore };
  }, call);

  const getById = Effect.fn("MessageRepository.getById")(function* (
    messageId: number,
  ) {
    const message = yield* queries.findById(messageId);
    if (Option.isNone(message)) return Option.none();
    const files = yield* attachments.listByMessageId(messageId);
    return Option.some({ ...message.value, attachments: files });
  }, call);

  const findByClientMsgId = Effect.fn("MessageRepository.findByClientMsgId")(
    (channelId: string, senderId: string, clientMsgId: string) =>
      queries.findByClientMsgId({ channelId, senderId, clientMsgId }),
    call,
  );

  const sync = Effect.fn("MessageRepository.sync")(function* (
    cursors: ReadonlyArray<SyncCursor>,
  ) {
    if (cursors.length === 0) return new Map<string, MessageBatch>();
    const rows = yield* queries.sync({
      cursors,
      fetchLimit: SYNC_BATCH_SIZE + 1,
    });
    const batches = syncBatches(cursors, rows);
    if (batches === undefined)
      return yield* Effect.die(
        new Error("sync returned an unrequested channel"),
      );
    return batches;
  }, call);

  const sinceJoin = Effect.fn("MessageRepository.sinceJoin")(function* (
    channelId: string,
    joinedAt: string,
  ) {
    const rows = yield* queries.sinceJoin({
      channelId,
      joinedAt,
      fetchLimit: SYNC_BATCH_SIZE + 1,
    });
    const hasMore = rows.length > SYNC_BATCH_SIZE;
    return { messages: hasMore ? [] : rows, hasMore };
  }, call);

  return { list, getById, findByClientMsgId, sync, sinceJoin };
});

// Inserts (counted in kithwire_messages_sent_total), edits, Card Actions and
// deletions.
const makeMessageWrites = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const metrics = yield* Metrics;
  const call = repositoryCall(metrics);
  const uploads = uploadAttachmentQueries(sql);
  const queries = messageWriteQueries(sql);

  const wake = (yield* OutboxWake).signal;
  const afterCommit = Effect.tap(wake);
  const afterCommitIfSome = <A, E, R>(
    effect: Effect.Effect<Option.Option<A>, E, R>,
  ) =>
    Effect.tap(effect, (result) =>
      Option.isSome(result) ? wake : Effect.void,
    );
  const afterCommitIfTrue = <E, R>(effect: Effect.Effect<boolean, E, R>) =>
    Effect.tap(effect, (changed) => (changed ? wake : Effect.void));
  const countInsert = Effect.sync(() => metrics.messagesSent.inc());

  const insert = Effect.fn("MessageRepository.insert")(
    (message: NewMessage) =>
      queries.insert(message).pipe(afterCommit, Effect.tap(countInsert)),
    rejectDuplicate,
    call,
  );

  const insertWithAttachments = Effect.fn(
    "MessageRepository.insertWithAttachments",
  )(
    (
      message: NewMessage,
      files: ReadonlyArray<AttachedUpload>,
      claim: UploadClaim,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const row = yield* queries.insert(message);
            const rows = yield* attachUploads(uploads, files, {
              ...claim,
              messageId: row.id,
              channelId: message.channelId,
            });
            return { ...row, attachments: rows };
          }),
        )
        .pipe(afterCommit, Effect.tap(countInsert)),
    rejectDuplicate,
    call,
  );

  return {
    insert,
    insertWithAttachments,
    update: Effect.fn("MessageRepository.update")(
      (messageId: number, channelId: string, updates: MessageUpdates) =>
        queries
          .update({ messageId, channelId, ...updates })
          .pipe(afterCommitIfSome),
      call,
    ),
    appendCardAction: Effect.fn("MessageRepository.appendCardAction")(
      (messageId: number, channelId: string, record: CardActionRecord) =>
        queries
          .appendCardAction({ messageId, channelId, record })
          .pipe(afterCommitIfSome),
      call,
    ),
    softDelete: Effect.fn("MessageRepository.softDelete")(
      (messageId: number, channelId: string) =>
        queries.markDeleted({ messageId, channelId }).pipe(afterCommitIfTrue),
      call,
    ),
  };
});

export class MessageRepository extends Context.Service<
  MessageRepository,
  {
    insert(
      message: NewMessage,
    ): Effect.Effect<MessageRow, DuplicateClientMsgId>;
    // Stores the message and, in the same transaction, consumes the upload
    // reservation of every file: each attachment's size and type are its
    // reservation's (upload-reservations.ts).
    insertWithAttachments(
      message: NewMessage,
      uploads: ReadonlyArray<AttachedUpload>,
      claim: UploadClaim,
    ): Effect.Effect<
      MessageWithAttachments,
      DuplicateClientMsgId | UploadNotAttachable
    >;
    list(channelId: string, page: MessagePage): Effect.Effect<MessageBatch>;
    getById(
      messageId: number,
    ): Effect.Effect<Option.Option<MessageWithAttachments>>;
    findByClientMsgId(
      channelId: string,
      senderId: string,
      clientMsgId: string,
    ): Effect.Effect<Option.Option<MessageRow>>;
    update(
      messageId: number,
      channelId: string,
      updates: MessageUpdates,
    ): Effect.Effect<Option.Option<MessageRow>>;
    appendCardAction(
      messageId: number,
      channelId: string,
      record: CardActionRecord,
    ): Effect.Effect<Option.Option<MessageRow>>;
    // False when the channel has no such message. A repeated deletion is
    // announced again.
    softDelete(messageId: number, channelId: string): Effect.Effect<boolean>;
    search(
      channelId: string,
      query: string,
      limit: number,
    ): Effect.Effect<ReadonlyArray<MessageRow>, SearchTimedOut>;
    sinceJoin(channelId: string, joinedAt: string): Effect.Effect<MessageBatch>;
    sync(
      cursors: ReadonlyArray<SyncCursor>,
    ): Effect.Effect<ReadonlyMap<string, MessageBatch>>;
  }
>()("@kithwire/gateway/db/MessageRepository") {
  static readonly layer = Layer.effect(
    MessageRepository,
    Effect.gen(function* () {
      return MessageRepository.of({
        ...(yield* makeMessageReads),
        ...(yield* makeMessageSearch),
        ...(yield* makeMessageWrites),
      });
    }),
  );
}
