import type { ServerFrame } from "@kithwire/chat-core";

// Frames that state the latest value of something (a participant, a read
// position, typing, presence): a newer frame of the same family replaces an
// older one, so only the newest of each family has to arrive.
export const stateFamily = (
  frame: ServerFrame,
): ReadonlyArray<string> | undefined => {
  switch (frame.type) {
    case "participant.joined":
    case "participant.left":
    case "participant.updated":
      return ["participant", frame.channel_id, frame.user_id];
    case "read.updated":
      return ["read", frame.channel_id, frame.user_id];
    case "typing.update":
      return ["typing", frame.channel_id, frame.user_id];
    case "presence.update":
      return ["presence", frame.user_id];
    default:
      return undefined;
  }
};

// A typing start is repeated by the typist; every other state frame is
// retried until it arrives or is replaced.
export const stateNeedsRecovery = (frame: ServerFrame) =>
  stateFamily(frame) !== undefined &&
  !(frame.type === "typing.update" && frame.is_typing);

// What a socket that never received the join is sent instead of an update.
export const asJoined = (
  frame: Extract<ServerFrame, { type: "participant.updated" }>,
): ServerFrame => ({
  type: "participant.joined",
  channel_id: frame.channel_id,
  user_id: frame.user_id,
  role: frame.role,
  joined_at: frame.joined_at,
  metadata: frame.metadata,
});
