import { Clock, Effect, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { auditActor } from "../../auth/admin-access";
import { AdminAuditLog } from "../../db/admin-audit-log";
import { AdminChannelRepository } from "../../db/admin-channels";
import { AttachmentRepository } from "../../db/attachments";
import { MessageRepository } from "../../db/messages";
import { ObjectStorage } from "../../s3/object-storage";
import { optionalWireId, wireId } from "../../validation/schemas";
import { RestApi } from "../api/api";
import type { AdminContentApi } from "../api/admin-content-api";
import { CurrentAdmin } from "../api/admin-authorization";
import type { RequestOf } from "../api/request-of";
import { NotFound } from "../api/rest-errors";
import { makeListAuditEvents } from "./admin-audit-events";
import { channelNotFound } from "./admin-directory-handlers";
import { historyResponse } from "./message-read-responses";

type Request<Name extends keyof (typeof AdminContentApi)["endpoints"]> =
  RequestOf<typeof AdminContentApi, Name>;

// Long enough to open a file, short enough that a copied link soon dies.
export const ATTACHMENT_URL_TTL_SECONDS = 300;

// The path's Channel, when it belongs to the path's Application.
const makeRequireChannel = Effect.gen(function* () {
  const channels = yield* AdminChannelRepository;
  return Effect.fn("ContentHandlers.requireChannel")(function* (
    app: string,
    channelId: string,
  ) {
    if (Option.isNone(yield* channels.find(app, channelId)))
      return yield* channelNotFound();
  });
});

// Records a Content read before any content is read, for every actor and
// every request: the server decides, so paging, retries and other clients
// cannot skip it. The same actor reading the same target again within ten
// minutes adds no row (AdminAuditLog.recordContentRead). A read whose record
// cannot be written fails (500) rather than go unrecorded.
const makeRecordContentRead = Effect.gen(function* () {
  const auditLog = yield* AdminAuditLog;
  return Effect.fn("ContentHandlers.recordContentRead")(function* (
    target: Readonly<Record<string, string>>,
  ) {
    const { actor, application } = yield* CurrentAdmin;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { type, id } = auditActor(actor);
    yield* auditLog.recordContentRead({
      actorType: type,
      actorId: id,
      applicationId: application.id,
      target,
      requestId: request.headers["x-request-id"] ?? null,
    });
  });
});

// One page of history, each a Content read of the Channel.
const makeListMessages = Effect.gen(function* () {
  const messages = yield* MessageRepository;
  const requireChannel = yield* makeRequireChannel;
  const recordContentRead = yield* makeRecordContentRead;
  return Effect.fnUntraced(function* ({
    params,
    query,
  }: Request<"listMessages">) {
    yield* requireChannel(params.app, params.channelId);
    yield* recordContentRead({ channel_id: params.channelId });
    const page = yield* messages.list(params.channelId, {
      before: optionalWireId(query.before),
      after: optionalWireId(query.after),
      limit: query.limit,
    });
    return yield* historyResponse(page.messages, page.hasMore);
  });
});

// Deleted as a client's deletion is: the outbox announces message.deleted.
const makeDeleteMessage = Effect.gen(function* () {
  const messages = yield* MessageRepository;
  const requireChannel = yield* makeRequireChannel;
  return Effect.fn("ContentHandlers.deleteMessage")(function* ({
    params,
  }: Request<"deleteMessage">) {
    yield* requireChannel(params.app, params.channelId);
    if (
      !(yield* messages.softDelete(wireId(params.messageId), params.channelId))
    )
      return yield* new NotFound({ error: "Message not found" });
  });
});

const makeAttachmentUrl = Effect.gen(function* () {
  const attachments = yield* AttachmentRepository;
  const storage = yield* ObjectStorage;
  const requireChannel = yield* makeRequireChannel;
  const recordContentRead = yield* makeRecordContentRead;
  return Effect.fn("ContentHandlers.attachmentUrl")(function* ({
    params,
  }: Request<"attachmentUrl">) {
    yield* requireChannel(params.app, params.channelId);
    const attachment = yield* attachments.findInChannel(
      wireId(params.attachmentId),
      params.channelId,
    );
    if (Option.isNone(attachment))
      return yield* new NotFound({ error: "Attachment not found" });
    yield* recordContentRead({
      channel_id: params.channelId,
      attachment_id: String(attachment.value.id),
    });
    const now = yield* Clock.currentTimeMillis;
    const url = yield* storage.presignGet(
      attachment.value.storage_key,
      ATTACHMENT_URL_TTL_SECONDS,
    );
    return {
      url,
      expires_at: new Date(now + ATTACHMENT_URL_TTL_SECONDS * 1000),
    };
  });
});

const makeApplicationAuditEvents = Effect.gen(function* () {
  const list = yield* makeListAuditEvents;
  return ({ params, query }: Request<"listAuditEvents">) =>
    list(params.app, query);
});

// Message content, its moderation, and the audit log.
export const ContentHandlers = HttpApiBuilder.group(
  RestApi,
  "content",
  (handlers) =>
    Effect.map(
      Effect.all({
        listMessages: makeListMessages,
        deleteMessage: makeDeleteMessage,
        attachmentUrl: makeAttachmentUrl,
        listAuditEvents: makeApplicationAuditEvents,
      }),
      (all) => handlers.handleAll(all),
    ),
);
