import type { ReadUpdateFrame } from "@kithwire/chat-core";
import { Effect, Option } from "effect";
import { ResourceBindings } from "../../auth/resource-bindings";
import { BadRequest } from "../protocol-errors";
import { ReadReceiptRepository } from "../../db/read-receipts";
import type { Connection } from "../connection";
import { Connections } from "../connections";

// The dispatcher drops read frames for a channel the user is not in silently.
// A read that does not move the stored position forward announces nothing.
export const makeReadHandler = Effect.gen(function* () {
  const connections = yield* Connections;
  const readReceipts = yield* ReadReceiptRepository;
  const bindings = yield* ResourceBindings;

  return Effect.fnUntraced(function* (
    connection: Connection,
    frame: ReadUpdateFrame,
  ) {
    const { channel_id: channelId, last_read_msg_id: lastReadMsgId } = frame;
    yield* bindings
      .require(connection.principal.applicationId, channelId, lastReadMsgId)
      .pipe(Effect.mapError((e) => new BadRequest({ message: e.reason })));
    const advanced = yield* readReceipts.advance(
      channelId,
      connection.userId,
      lastReadMsgId,
    );
    if (Option.isNone(advanced)) return;
    // Every member's sockets, the reader's own included: its other devices
    // follow the position too (their unread counts go down).
    yield* connections.broadcastToChannel(channelId, {
      type: "read.updated",
      channel_id: channelId,
      user_id: connection.userId,
      last_read_msg_id: advanced.value,
    });
  });
});
