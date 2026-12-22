import type { ClientFrame } from "@kithwire/chat-core";
import { Effect } from "effect";
import { validFrame, wireId } from "../validation/schemas";
import { BadRequest } from "./protocol-errors";

const refOf = (value: unknown): string | undefined =>
  typeof value === "object" &&
  value !== null &&
  "ref" in value &&
  typeof value.ref === "string"
    ? value.ref
    : undefined;

// The schemas admit BIGINT ids as decimal strings; from here on they are the
// numbers core's frame types declare, so nothing echoes a client's spelling.
const withNumericIds = (frame: ClientFrame): ClientFrame => {
  switch (frame.type) {
    case "message.send":
      return frame.parent_id === undefined
        ? frame
        : { ...frame, parent_id: wireId(frame.parent_id) };
    case "message.update":
    case "message.delete":
    case "card.action":
      return { ...frame, message_id: wireId(frame.message_id) };
    case "read.update":
      return { ...frame, last_read_msg_id: wireId(frame.last_read_msg_id) };
    case "sync.request":
      return {
        ...frame,
        channels: frame.channels.map((channel) => ({
          ...channel,
          last_msg_id: wireId(channel.last_msg_id),
        })),
      };
    default:
      return frame;
  }
};

// Raw socket text to a client frame. Ajv over frameSchemas decides what is
// valid, because the native conformance script exports those schemas to iOS
// and Android (); a refusal names the
// frame's ref when it has one.
export const decodeFrame = Effect.fnUntraced(function* (raw: string) {
  const parsed = yield* Effect.try({
    try: (): unknown => JSON.parse(raw),
    catch: () => new BadRequest({ message: "Invalid JSON" }),
  });
  // Ajv only throws on a programming error, which is a defect.
  const frame = yield* Effect.try(() =>
    validFrame(parsed) ? parsed : undefined,
  ).pipe(Effect.orDie);
  if (frame === undefined) {
    return yield* new BadRequest({
      ref: refOf(parsed),
      message:
        "Invalid client frame: check UUID identifiers, field types, and limits",
    });
  }
  return withNumericIds(frame);
});
