import {
  MESSAGE_CONTENT_MAX,
  type MessageDeleteFrame,
  type MessageUpdatedFrame,
  type MessageUpdateFrame,
} from "@kithwire/chat-core";
import { Effect, Option } from "effect";
import { MessageRepository } from "../../db/messages";
import { hasReservedMetadataKey } from "../../validation/schemas";
import type { Connection } from "../connection";
import { BadRequest, MESSAGE_NOT_FOUND, NotFound } from "../protocol-errors";

// The sender's ack echoes `ref`, which core's MessageUpdatedFrame does not
// declare (the cast below also covers nullable content): remove both once
// packages/core/src/protocol/frames.ts declares them.
type MessageUpdateAck = MessageUpdatedFrame & { ref: string };

// Edits and deletes of a user's own messages; the dispatcher has checked the
// ownership (Access.require). Sending is in message-send.ts.
export const makeMessageEditHandlers = Effect.gen(function* () {
  const messages = yield* MessageRepository;

  const update = Effect.fn("MessageEditHandlers.update")(function* (
    connection: Connection,
    frame: MessageUpdateFrame,
  ) {
    const { ref, channel_id: channelId, content, metadata } = frame;
    const messageId = frame.message_id;

    // Ajv counts code points; the limit is on UTF-16 units (matches message.send).
    if (content !== undefined && content.length > MESSAGE_CONTENT_MAX) {
      return yield* new BadRequest({
        ref,
        message: `Content exceeds ${MESSAGE_CONTENT_MAX} characters`,
      });
    }
    // metadata._actions is written only by card.action.
    if (hasReservedMetadataKey(metadata)) {
      return yield* new BadRequest({
        ref,
        message: "metadata._actions is reserved",
      });
    }
    const updated = yield* messages.update(messageId, channelId, {
      content,
      metadata,
    });
    if (Option.isNone(updated)) {
      return yield* new NotFound({ ref, message: MESSAGE_NOT_FOUND });
    }

    // Ack the sender; the durable outbox announces the committed edit.
    const ack = {
      type: "message.updated",
      ref,
      id: updated.value.id,
      channel_id: channelId,
      content: updated.value.content,
      metadata: updated.value.metadata,
      updated_at: updated.value.updated_at.toISOString(),
    } as MessageUpdateAck;
    yield* connection.send(ack);
  });

  const remove = Effect.fn("MessageEditHandlers.delete")(function* (
    _connection: Connection,
    frame: MessageDeleteFrame,
  ) {
    const { channel_id: channelId, message_id: messageId } = frame;
    yield* messages.softDelete(messageId, channelId);
  });

  return { update, remove };
});
