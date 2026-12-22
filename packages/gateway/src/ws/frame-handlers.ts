import type { ClientFrame } from "@kithwire/chat-core";
import { Context, Effect, Layer } from "effect";
import type { Connection } from "./connection";
import { makeCardActionHandler } from "./handlers/card";
import { makeMessageEditHandlers } from "./handlers/message";
import { makeMessageSendHandler } from "./handlers/message-send";
import { makeReadHandler } from "./handlers/read";
import { makeStreamHandlers } from "./handlers/stream";
import { makeSyncHandler } from "./handlers/sync";
import { makeTypingHandler } from "./handlers/typing";
import type { ProtocolError } from "./protocol-errors";

export type FrameHandler<T extends ClientFrame["type"]> = (
  connection: Connection,
  frame: Extract<ClientFrame, { type: T }>,
) => Effect.Effect<void, ProtocolError>;

// One handler per client frame type; the dispatcher authorizes a frame and
// hands it to the handler of its type.
export class FrameHandlers extends Context.Service<
  FrameHandlers,
  { readonly [T in ClientFrame["type"]]: FrameHandler<T> }
>()("@kithwire/gateway/ws/FrameHandlers") {
  static readonly layer = Layer.effect(
    FrameHandlers,
    Effect.gen(function* () {
      const edits = yield* makeMessageEditHandlers;
      const streams = yield* makeStreamHandlers;
      const typing = yield* makeTypingHandler;
      return FrameHandlers.of({
        "message.send": yield* makeMessageSendHandler,
        "message.update": edits.update,
        "message.delete": edits.remove,
        "typing.start": typing,
        "typing.stop": typing,
        "stream.update": streams.update,
        "stream.end": streams.end,
        "card.action": yield* makeCardActionHandler,
        "read.update": yield* makeReadHandler,
        "sync.request": yield* makeSyncHandler,
      });
    }),
  );
}
