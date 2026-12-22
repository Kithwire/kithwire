import { MESSAGE_PAGE_MAX } from "@kithwire/chat-core";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { AttachmentRow } from "../../db/attachments";
import { MessageRow } from "../../db/message-row";
import { Authorization } from "./authorization";
import {
  BadRequest,
  Conflict,
  DuplicateMessage,
  Forbidden,
  NotFound,
  ServiceUnavailable,
  TooManyRequests,
} from "./rest-errors";
import {
  Content,
  CursorText,
  CustomType,
  MessageAttachments,
  MessageType,
  Metadata,
  NO_QUERY,
  Uuid,
  WireId,
  WireIdText,
} from "./wire-schemas";

const AttachmentBody = Schema.Struct({
  ...AttachmentRow.fields,
  url: Schema.String,
});

export const MessageBody = Schema.Struct({
  ...MessageRow.fields,
  attachments: Schema.Array(AttachmentBody),
});

export const MessagePageBody = Schema.Struct({
  messages: Schema.Array(MessageBody),
  has_more: Schema.Boolean,
});

export const PageLimit = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MESSAGE_PAGE_MAX }),
);

const channelId = { channelId: Uuid };
const messageParams = { ...channelId, messageId: WireIdText };
const errors = [BadRequest, Forbidden, NotFound];

export class MessagesApi extends HttpApiGroup.make("messages")
  .add(
    HttpApiEndpoint.get("list", "/channels/:channelId/messages", {
      params: channelId,
      // A page reads one way from one cursor.
      query: Schema.Struct({
        before: Schema.optionalKey(WireIdText),
        after: Schema.optionalKey(CursorText),
        limit: Schema.optionalKey(PageLimit),
      }).check(
        Schema.makeFilter(
          (query) =>
            query.before === undefined ||
            query.after === undefined ||
            "before and after cannot be combined",
        ),
      ),
      success: MessagePageBody,
      error: errors,
    }),
    HttpApiEndpoint.post("send", "/channels/:channelId/messages", {
      params: channelId,
      query: NO_QUERY,
      payload: Schema.Struct({
        type: Schema.optionalKey(MessageType),
        content: Schema.optionalKey(Content),
        metadata: Schema.optionalKey(Metadata),
        custom_type: Schema.optionalKey(CustomType),
        client_msg_id: Uuid,
        parent_id: Schema.optionalKey(WireId),
        attachments: Schema.optionalKey(MessageAttachments),
      }),
      success: MessageBody.pipe(HttpApiSchema.status(201)),
      // A file message also answers for its uploads
      // (rest/server/upload-confirmation.ts): 404 for an unknown one, 409
      // `{ error }` for one that is expired, already attached or not stored
      // yet, and 503 when storage cannot be asked.
      error: [
        ...errors,
        DuplicateMessage,
        Conflict,
        TooManyRequests,
        ServiceUnavailable,
      ],
    }),
    HttpApiEndpoint.patch("edit", "/channels/:channelId/messages/:messageId", {
      params: messageParams,
      query: NO_QUERY,
      payload: Schema.Struct({
        content: Schema.optionalKey(Content),
        metadata: Schema.optionalKey(Metadata),
      }).check(Schema.isMinProperties(1)),
      success: MessageBody,
      error: errors,
    }),
    HttpApiEndpoint.delete(
      "remove",
      "/channels/:channelId/messages/:messageId",
      {
        params: messageParams,
        query: NO_QUERY,
        error: errors,
      },
    ),
  )
  .middleware(Authorization) {}
