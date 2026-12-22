import type { ReadUpdatedFrame } from "@kithwire/chat-core";
import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { ResourceBindings } from "../../auth/resource-bindings";
import { BadRequest } from "../api/rest-errors";
import { ReadReceiptRepository } from "../../db/read-receipts";
import { wireId } from "../../validation/schemas";
import { Connections } from "../../ws/connections";
import { RestApi } from "../api/api";
import { CurrentUser } from "../api/authorization";

export const ReadReceiptsHandlers = HttpApiBuilder.group(
  RestApi,
  "readReceipts",
  Effect.fn("ReadReceiptsHandlers")(function* (handlers) {
    const readReceipts = yield* ReadReceiptRepository;
    const connections = yield* Connections;
    const bindings = yield* ResourceBindings;

    return handlers
      .handle("list", ({ params }) =>
        Effect.map(readReceipts.list(params.channelId), (receipts) => ({
          receipts,
        })),
      )
      .handle(
        "mark",
        Effect.fn("ReadReceiptsHandlers.mark")(function* ({ params, payload }) {
          const { userId, applicationId } = yield* CurrentUser;
          const lastReadMsgId = wireId(payload.last_read_msg_id);
          yield* bindings
            .require(applicationId, params.channelId, lastReadMsgId)
            .pipe(Effect.mapError((e) => new BadRequest({ error: e.reason })));
          const advanced = yield* readReceipts.advance(
            params.channelId,
            userId,
            lastReadMsgId,
          );
          // Announced to every member's sockets, the reader's own included,
          // and only when the stored position moved forward.
          if (Option.isSome(advanced))
            yield* connections.broadcastToChannel(params.channelId, {
              type: "read.updated",
              channel_id: params.channelId,
              user_id: userId,
              last_read_msg_id: advanced.value,
            } satisfies ReadUpdatedFrame);
          return { ok: true as const };
        }),
      );
  }),
);
