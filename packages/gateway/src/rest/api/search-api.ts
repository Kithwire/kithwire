import { Schema, Struct } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { MessageRow } from "../../db/message-row";
import { Authorization } from "./authorization";
import { PageLimit } from "./messages-api";
import {
  BadRequest,
  Forbidden,
  ServiceUnavailable,
  TooManyRequests,
} from "./rest-errors";
import { text, Uuid } from "./wire-schemas";

const SEARCH_QUERY_MAX = 5000;

export const FoundMessage = Schema.Struct(
  Struct.pick(MessageRow.fields, [
    "id",
    "channel_id",
    "sender_id",
    "type",
    "content",
    "metadata",
    "custom_type",
    "client_msg_id",
    "parent_id",
    "created_at",
  ]),
);

export const SearchBody = Schema.Struct({
  messages: Schema.Array(FoundMessage),
});

export class SearchApi extends HttpApiGroup.make("search")
  .add(
    HttpApiEndpoint.get("messages", "/channels/:channelId/messages/search", {
      params: { channelId: Uuid },
      query: {
        q: text(SEARCH_QUERY_MAX),
        limit: Schema.optionalKey(PageLimit),
      },
      success: SearchBody,
      error: [BadRequest, Forbidden, TooManyRequests, ServiceUnavailable],
    }),
  )
  .middleware(Authorization) {}
