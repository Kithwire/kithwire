import type { TypingStartFrame, TypingStopFrame } from "@kithwire/chat-core";
import { Effect } from "effect";
import type { Connection } from "../connection";
import { Typing } from "../typing";

// The dispatcher drops typing frames for a channel the user may not write in.
export const makeTypingHandler = Effect.gen(function* () {
  const typing = yield* Typing;

  return Effect.fnUntraced(function* (
    connection: Connection,
    frame: TypingStartFrame | TypingStopFrame,
  ) {
    yield* typing.update(
      connection.principal,
      frame.channel_id,
      frame.type === "typing.start",
    );
  });
});
