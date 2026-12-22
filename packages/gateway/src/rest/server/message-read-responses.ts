import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import type { AttachmentRow } from "../../db/attachments";
import type { MessageRow } from "../../db/message-row";
import type { MessageBody } from "../api/messages-api";
import type { FoundMessage } from "../api/search-api";

const searchMessage = (
  message: MessageRow,
): Omit<typeof FoundMessage.Type, "created_at"> & { created_at: string } => ({
  id: message.id,
  channel_id: message.channel_id,
  sender_id: message.sender_id,
  type: message.type,
  content: message.content,
  metadata: message.metadata,
  custom_type: message.custom_type,
  client_msg_id: message.client_msg_id,
  parent_id: message.parent_id,
  created_at: message.created_at.toISOString(),
});

// SqlSchema validates the rows. Format Dates once before JSON.stringify,
// without running the full success-schema validation a second time.
// Client history carries download URLs on attachments; the Admin API's does
// not (rest/api/admin-content-api.ts).
export const historyResponse = (
  messages: ReadonlyArray<
    | typeof MessageBody.Type
    | (MessageRow & { readonly attachments: ReadonlyArray<AttachmentRow> })
  >,
  hasMore: boolean,
) =>
  HttpServerResponse.json({
    messages: messages.map((message) => ({
      ...message,
      created_at: message.created_at.toISOString(),
      updated_at: message.updated_at.toISOString(),
      attachments: message.attachments.map((file) => ({
        ...file,
        created_at: file.created_at.toISOString(),
      })),
    })),
    has_more: hasMore,
  }).pipe(Effect.orDie);

export const searchResponse = (messages: ReadonlyArray<MessageRow>) =>
  HttpServerResponse.json({
    messages: messages.map(searchMessage),
  }).pipe(Effect.orDie);
