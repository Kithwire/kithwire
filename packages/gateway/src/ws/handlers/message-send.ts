import { ResourceBindings } from "../../auth/resource-bindings";
import {
  MESSAGE_CONTENT_MAX,
  type MessageSendFrame,
} from "@kithwire/chat-core";
import { Effect, Option } from "effect";
import { MessageRepository } from "../../db/messages";
import { RateLimiters } from "../../rate-limit/rate-limiters";
import {
  hasReservedMetadataKey,
  lacksRequiredContent,
  TEXT_WITHOUT_CONTENT,
} from "../../validation/schemas";
import type { Connection } from "../connection";
import { BadRequest, DuplicateMessage } from "../protocol-errors";
import { requireWithinRateLimit } from "./guards";

// A retry of a message that is already stored: the reply names the stored one
// so the sender can settle its pending message. The key is (channel_id,
// sender_id, client_msg_id) (sql/007), so the stored row is the sender's own.
const makeDuplicateRejection = Effect.gen(function* () {
  const messages = yield* MessageRepository;

  return Effect.fn("DuplicateRejection.of")(function* (
    connection: Connection,
    frame: MessageSendFrame,
  ) {
    const stored = Option.getOrThrow(
      yield* messages.findByClientMsgId(
        frame.channel_id,
        connection.userId,
        frame.client_msg_id,
      ),
    );
    return yield* new DuplicateMessage({
      ref: frame.ref,
      message: "Duplicate message",
      id: stored.id,
      createdAt: stored.created_at.toISOString(),
    });
  });
});

// What is wrong with a message.send's body, if anything.
// Files are uploaded and bound to their message by REST POST
// /channels/:id/messages; the WebSocket stored a file message without them.
export const FILES_OVER_REST =
  "File messages and attachments are sent with REST POST /channels/:id/messages";

// frameSchemas admit an attachments array that core's frame type leaves out.
const attachmentCount = (frame: MessageSendFrame): number => {
  const attachments: unknown = (frame as { attachments?: unknown }).attachments;
  return Array.isArray(attachments) ? attachments.length : 0;
};

const bodyViolation = (frame: MessageSendFrame): string | undefined => {
  if (frame.msg_type === "file" || attachmentCount(frame) > 0)
    return FILES_OVER_REST;
  if (lacksRequiredContent(frame.msg_type ?? "text", frame.content))
    return TEXT_WITHOUT_CONTENT;
  // Ajv counts code points; the limit is on UTF-16 units.
  if ((frame.content ?? "").length > MESSAGE_CONTENT_MAX)
    return `Content exceeds ${MESSAGE_CONTENT_MAX} characters`;
  // metadata._actions is written only by card.action.
  if (hasReservedMetadataKey(frame.metadata))
    return "metadata._actions is reserved";
  return undefined;
};

export const makeMessageSendHandler = Effect.gen(function* () {
  const messages = yield* MessageRepository;
  const limits = yield* RateLimiters;
  const references = yield* ResourceBindings;
  const rejectDuplicate = yield* makeDuplicateRejection;

  return Effect.fnUntraced(function* (
    connection: Connection,
    frame: MessageSendFrame,
  ) {
    const { ref, channel_id: channelId, client_msg_id: clientMsgId } = frame;
    const violation = bodyViolation(frame);
    if (violation) return yield* new BadRequest({ ref, message: violation });
    yield* requireWithinRateLimit(
      limits.message(connection.principal, channelId),
      ref,
    );

    yield* references
      .require(connection.principal.applicationId, channelId, frame.parent_id)
      .pipe(
        Effect.mapError(
          (error) => new BadRequest({ ref, message: error.reason }),
        ),
      );
    const row = yield* messages
      .insert({
        channelId,
        senderId: connection.userId,
        type: frame.msg_type ?? "text",
        content: frame.content ?? "",
        metadata: frame.metadata ?? {},
        clientMsgId,
        customType: frame.custom_type,
        parentId: frame.parent_id,
      })
      .pipe(
        Effect.catchTag("DuplicateClientMsgId", () =>
          rejectDuplicate(connection, frame),
        ),
      );

    yield* connection.send({
      type: "message.ack",
      ref,
      id: row.id,
      channel_id: channelId,
      client_msg_id: clientMsgId,
      created_at: row.created_at.toISOString(),
    });
  });
});
