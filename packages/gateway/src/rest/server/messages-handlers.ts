import { ResourceBindings } from "../../auth/resource-bindings";
import { Effect, Exit, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AttachmentRepository } from "../../db/attachments";
import type { NewMessage } from "../../db/message-queries";
import { MessageRepository } from "../../db/messages";
import {
  exceedsJsonCap,
  hasReservedMetadataKey,
  lacksRequiredContent,
  optionalWireId,
  TEXT_WITHOUT_CONTENT,
  wireId,
} from "../../validation/schemas";
import { RestApi } from "../api/api";
import { CurrentUser } from "../api/authorization";
import type { MessagesApi } from "../api/messages-api";
import type { RequestOf } from "../api/request-of";
import {
  BadRequest,
  DuplicateMessage,
  NotFound,
  TooManyRequests,
} from "../api/rest-errors";
import { RateLimiters } from "../../rate-limit/rate-limiters";
import type { MessageAttachments } from "../api/wire-schemas";
import { makeMessageBodies } from "./message-bodies";
import { historyResponse } from "./message-read-responses";
import { makeUploadConfirmation } from "./upload-confirmation";
import {
  type UploadRefused,
  uploadRefusalAnswer,
  type UploadSender,
} from "./upload-refusals";

type Request<Name extends keyof (typeof MessagesApi)["endpoints"]> = RequestOf<
  typeof MessagesApi,
  Name
>;

// The checks every message write applies to its metadata: the 10KB cap, and
// metadata._actions, which only card.action writes.
const refuseInvalidMetadata = (metadata: unknown) =>
  exceedsJsonCap(metadata)
    ? Effect.fail(new BadRequest({ error: "Metadata exceeds 10KB" }))
    : hasReservedMetadataKey(metadata)
      ? Effect.fail(new BadRequest({ error: "metadata._actions is reserved" }))
      : Effect.void;

const makeList = Effect.gen(function* () {
  const messages = yield* MessageRepository;
  const bodies = yield* makeMessageBodies;

  return Effect.fnUntraced(function* ({ params, query }: Request<"list">) {
    const page = yield* messages.list(params.channelId, {
      before: optionalWireId(query.before),
      after: optionalWireId(query.after),
      limit: query.limit,
    });
    const enriched = yield* bodies.withMessageDownloadUrls(page.messages);
    return yield* historyResponse(enriched, page.hasMore);
  });
});

const duplicateOf = (stored: { id: number; created_at: Date }) =>
  new DuplicateMessage({
    error: "Duplicate message",
    id: stored.id,
    created_at: stored.created_at.toISOString(),
  });

// The uploads are confirmed and copied first; the transaction then consumes
// their reservations, so of two messages naming one upload exactly one is
// stored. The other is answered by what the reservation says now.
const makeFileStore = Effect.gen(function* () {
  const messages = yield* MessageRepository;
  const uploads = yield* makeUploadConfirmation;

  return Effect.fn("MessagesHandlers.storeFiles")(function* (
    message: NewMessage,
    files: typeof MessageAttachments.Type,
    sender: UploadSender,
  ) {
    const confirmed = yield* uploads.confirm(sender, files);
    return yield* messages
      .insertWithAttachments(message, confirmed, sender)
      .pipe(
        Effect.onExit((exit) =>
          uploads.settle(confirmed, Exit.isSuccess(exit)),
        ),
        Effect.catchTag("UploadNotAttachable", () =>
          Effect.flatMap(uploads.refusal(sender, files), Effect.fail),
        ),
      );
  });
});

const makeStore = Effect.gen(function* () {
  const messages = yield* MessageRepository;
  const storeFiles = yield* makeFileStore;

  // The key is (channel_id, sender_id, client_msg_id) (sql/007), so the
  // conflicting row is always the sender's own earlier send.
  const storedDuplicate = (message: NewMessage) =>
    messages.findByClientMsgId(
      message.channelId,
      message.senderId,
      message.clientMsgId,
    );

  const rejectDuplicate = Effect.fn("MessagesHandlers.rejectDuplicate")(
    function* (message: NewMessage) {
      return yield* duplicateOf(
        Option.getOrThrow(yield* storedDuplicate(message)),
      );
    },
  );

  // A retried file message finds its upload attached by its own first
  // attempt, or cleaned up since: that is the duplicate send the retry is
  // told about, as for any other message. Anything else is the upload's own
  // refusal.
  const rejectUpload = Effect.fn("MessagesHandlers.rejectUpload")(function* (
    message: NewMessage,
    refused: UploadRefused,
  ) {
    const stored = yield* storedDuplicate(message);
    return yield* Option.isSome(stored)
      ? duplicateOf(stored.value)
      : uploadRefusalAnswer(refused);
  });

  return Effect.fn("MessagesHandlers.store")(
    function* (
      message: NewMessage,
      files: typeof MessageAttachments.Type,
      sender: UploadSender,
    ) {
      if (files.length === 0) {
        const row = yield* messages.insert(message);
        return { ...row, attachments: [] };
      }
      return yield* storeFiles(message, files, sender);
    },
    (stored, message) =>
      stored.pipe(
        Effect.catchTag("DuplicateClientMsgId", () => rejectDuplicate(message)),
        Effect.catchTag("UploadRefused", (refused) =>
          rejectUpload(message, refused),
        ),
      ),
  );
});

const makeSend = Effect.gen(function* () {
  const bodies = yield* makeMessageBodies;
  const store = yield* makeStore;
  const references = yield* ResourceBindings;
  const limits = yield* RateLimiters;

  return Effect.fn("MessagesHandlers.send")(function* ({
    params,
    payload,
  }: Request<"send">) {
    const { userId, applicationId } = yield* CurrentUser;
    const metadata = payload.metadata ?? {};
    yield* refuseInvalidMetadata(metadata);
    const files = payload.attachments ?? [];
    const type = payload.type ?? (files.length === 0 ? "text" : "file");
    if (lacksRequiredContent(type, payload.content))
      return yield* new BadRequest({ error: TEXT_WITHOUT_CONTENT });
    if (payload.type === "file" && files.length === 0) {
      return yield* new BadRequest({
        error: "File messages must include at least one attachment",
      });
    }
    // The same buckets as message.send over the WebSocket.
    if (!(yield* limits.message({ applicationId, userId }, params.channelId)))
      return yield* new TooManyRequests({ error: "Rate limit exceeded" });
    yield* references
      .require(
        applicationId,
        params.channelId,
        optionalWireId(payload.parent_id),
        files.map((file) => file.storage_key),
      )
      .pipe(
        Effect.mapError((error) => new BadRequest({ error: error.reason })),
      );
    const stored = yield* store(
      {
        channelId: params.channelId,
        senderId: userId,
        type,
        content: payload.content ?? "",
        metadata,
        clientMsgId: payload.client_msg_id,
        customType: payload.custom_type,
        parentId: optionalWireId(payload.parent_id),
      },
      files,
      { applicationId, channelId: params.channelId, userId },
    );
    return {
      ...stored,
      attachments: yield* bodies.withDownloadUrls(stored.attachments),
    };
  });
});

const makeEdit = Effect.gen(function* () {
  const messages = yield* MessageRepository;
  const attachments = yield* AttachmentRepository;
  const bodies = yield* makeMessageBodies;

  return Effect.fn("MessagesHandlers.edit")(function* ({
    params,
    payload,
  }: Request<"edit">) {
    const messageId = wireId(params.messageId);
    yield* refuseInvalidMetadata(payload.metadata);
    const updated = yield* messages.update(
      messageId,
      params.channelId,
      payload,
    );
    if (Option.isNone(updated)) {
      return yield* new NotFound({ error: "Message not found" });
    }
    const files = yield* attachments.listByMessageId(messageId);
    return {
      ...updated.value,
      attachments: yield* bodies.withDownloadUrls(files),
    };
  });
});

const makeRemove = Effect.gen(function* () {
  const messages = yield* MessageRepository;

  return Effect.fn("MessagesHandlers.remove")(function* ({
    params,
  }: Request<"remove">) {
    yield* messages.softDelete(wireId(params.messageId), params.channelId);
  });
});

export const MessagesHandlers = HttpApiBuilder.group(
  RestApi,
  "messages",
  (handlers) =>
    Effect.map(
      Effect.all({
        list: makeList,
        send: makeSend,
        edit: makeEdit,
        remove: makeRemove,
      }),
      (all) => handlers.handleAll(all),
    ),
);
