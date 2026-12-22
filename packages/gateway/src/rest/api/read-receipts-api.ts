import { Schema, Struct } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ReadReceiptRow } from "../../db/read-receipts";
import { Authorization } from "./authorization";
import { BadRequest, Forbidden } from "./rest-errors";
import { NO_QUERY, Uuid, WireId } from "./wire-schemas";

const ReceiptBody = Schema.Struct(
  Struct.pick(ReadReceiptRow.fields, [
    "user_id",
    "last_read_msg_id",
    "updated_at",
  ]),
);

const channelId = { channelId: Uuid };

export class ReadReceiptsApi extends HttpApiGroup.make("readReceipts")
  .add(
    HttpApiEndpoint.get("list", "/channels/:channelId/read", {
      params: channelId,
      query: NO_QUERY,
      success: Schema.Struct({ receipts: Schema.Array(ReceiptBody) }),
      error: [BadRequest, Forbidden],
    }),
    HttpApiEndpoint.post("mark", "/channels/:channelId/read", {
      params: channelId,
      query: NO_QUERY,
      payload: Schema.Struct({ last_read_msg_id: WireId }),
      success: Schema.Struct({ ok: Schema.Literal(true) }),
      error: [BadRequest, Forbidden],
    }),
  )
  .middleware(Authorization) {}
