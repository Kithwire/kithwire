/**
 * What a session may do in a channel. Policies grant these, and
 * `channel.capabilities` frames and REST channels list the caller's.
 */
export const CLIENT_ACTIONS = [
  "channel.read",
  "channel.list",
  "message.send",
  "message.update_own",
  "message.delete_own",
  "message.delete_any",
  "channel.create",
  "channel.update",
  "member.add",
  "member.remove",
  "member.leave",
] as const;
export type ClientAction = (typeof CLIENT_ACTIONS)[number];
