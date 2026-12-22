import type { ClientFrame } from "@kithwire/chat-core";
import { Clock, Effect } from "effect";
import { Access, deliveryDecision, sessionIsActive } from "../auth/access";
import type { ClientAction } from "@kithwire/chat-core";
import type { SessionPrincipal } from "../auth/policy";
import type { AuthDenied } from "../auth/session-auth";
import type { Connection } from "./connection";
import { FrameHandlers } from "./frame-handlers";
import {
  AuthenticationFailed,
  fromAuthDenied,
  type ProtocolError,
  refOf,
} from "./protocol-errors";

type ChannelFrame = Exclude<ClientFrame, { type: "sync.request" }>;
type SyncRequest = Extract<ClientFrame, { type: "sync.request" }>;

// The policy action each frame needs in its channel. A new frame type does
// not compile until it is listed here.
const FRAME_ACTION: Record<ChannelFrame["type"], ClientAction> = {
  "message.send": "message.send",
  "message.update": "message.update_own",
  "message.delete": "message.delete_own",
  "typing.start": "message.send",
  "typing.stop": "channel.read",
  "stream.update": "message.send",
  "stream.end": "channel.read",
  "card.action": "message.send",
  "read.update": "channel.read",
};

// Typing, Stream and read frames are dropped without an answer when they
// cannot reach the channel, like a socket that is not there.
const SILENT_FRAMES = new Set<ClientFrame["type"]>([
  "read.update",
  "typing.start",
  "typing.stop",
  "stream.update",
  "stream.end",
]);
const SILENT_POLICY_DENIALS = new Set([
  "Action denied by policy",
  "Channel is not active",
]);

const isSilentRefusal = (
  frame: ChannelFrame,
  error: AuthDenied,
  ref: string | undefined,
) => {
  if (!SILENT_FRAMES.has(frame.type)) return false;
  if (error.status === 404) return true;
  if (error.status !== 403) return false;
  return (
    error.reason === "Not a participant" ||
    (frame.type !== "read.update" &&
      ref === undefined &&
      SILENT_POLICY_DENIALS.has(error.reason))
  );
};

// Hands a frame to the handler of its type.
const handleWith =
  (handlers: FrameHandlers["Service"]) =>
  (
    connection: Connection,
    frame: ClientFrame,
  ): Effect.Effect<void, ProtocolError> => {
    switch (frame.type) {
      case "message.send":
        return handlers[frame.type](connection, frame);
      case "message.update":
        return handlers[frame.type](connection, frame);
      case "message.delete":
        return handlers[frame.type](connection, frame);
      case "typing.start":
        return handlers[frame.type](connection, frame);
      case "typing.stop":
        return handlers[frame.type](connection, frame);
      case "stream.update":
        return handlers[frame.type](connection, frame);
      case "stream.end":
        return handlers[frame.type](connection, frame);
      case "card.action":
        return handlers[frame.type](connection, frame);
      case "read.update":
        return handlers[frame.type](connection, frame);
      case "sync.request":
        return handlers[frame.type](connection, frame);
    }
  };

// A sync answers for the channels the session may read now and skips the
// others, so one channel left or deleted does not block catching up.
const readableChannelsWith = (access: Access["Service"]) =>
  Effect.fnUntraced(function* (
    principal: SessionPrincipal,
    frame: SyncRequest,
  ) {
    const ids = frame.channels.map((channel) => channel.channel_id);
    const authorization = yield* access.delivery([principal], ids);
    const now = yield* Clock.currentTimeMillis;
    if (!sessionIsActive(authorization, principal, now))
      return yield* new AuthenticationFailed({
        ref: refOf(frame),
        message: "Inactive session",
      });
    const decisions = new Map(
      ids.map((id) => [
        id,
        deliveryDecision(authorization, principal, id, now),
      ]),
    );
    if ([...decisions.values()].includes("unavailable"))
      return yield* Effect.die(
        new Error("Channel authorization is unavailable for sync"),
      );
    return {
      ...frame,
      channels: frame.channels.filter(
        (channel) => decisions.get(channel.channel_id) === "deliver",
      ),
    };
  });

// Whether the frame may reach its handler: false is a silent drop.
const mayActWith = (access: Access["Service"]) =>
  Effect.fnUntraced(function* (
    principal: SessionPrincipal,
    frame: ChannelFrame,
  ) {
    const ref = refOf(frame);
    return yield* access
      .require(
        principal,
        FRAME_ACTION[frame.type],
        "message_id" in frame
          ? {
              kind: "message",
              channelId: frame.channel_id,
              messageId: frame.message_id,
            }
          : { kind: "channel", channelId: frame.channel_id },
      )
      .pipe(
        Effect.as(true),
        Effect.catch((error) =>
          isSilentRefusal(frame, error, ref)
            ? Effect.succeed(false)
            : Effect.fail(fromAuthDenied(error, ref)),
        ),
      );
  });

// Authorizes a frame for its session and hands it to the handler of its type;
// a frame is answered by its handler only.
export const makeFrameDispatcher = Effect.gen(function* () {
  const access = yield* Access;
  const handle = handleWith(yield* FrameHandlers);
  const readableChannels = readableChannelsWith(access);
  const mayAct = mayActWith(access);

  return Effect.fnUntraced(function* (
    connection: Connection,
    frame: ClientFrame,
  ) {
    const { principal } = connection;
    if (frame.type === "sync.request")
      return yield* handle(
        connection,
        yield* readableChannels(principal, frame),
      );
    if (yield* mayAct(principal, frame)) yield* handle(connection, frame);
  });
});
