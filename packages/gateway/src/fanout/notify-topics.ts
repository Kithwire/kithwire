// Migration 012 and the first UUID byte chooses one of 256 shards.
export const MESSAGE_TOPICS = Array.from(
  { length: 256 },
  (_, shard) => `msg_s${shard.toString(16).padStart(2, "0")}`,
);
export const MEMBERSHIP_TOPIC = "kithwire_membership";
export const AUTH_TOPIC = "kithwire_auth";
export const CONTROL_TOPIC = "kithwire_control";
// A User's cached settings changed (migration 019: its rate limit multiplier).
export const USERS_TOPIC = "kithwire_users";
export const GLOBAL_TOPICS = [
  MEMBERSHIP_TOPIC,
  AUTH_TOPIC,
  CONTROL_TOPIC,
  USERS_TOPIC,
];
export const messageTopic = (channelId: string) =>
  `msg_s${channelId.slice(0, 2).toLowerCase()}`;
export const isMessageTopic = (topic: string) =>
  /^msg_s[0-9a-f]{2}$/.test(topic);
export const topicsForLane = (lane: number, lanes: number) => [
  ...MESSAGE_TOPICS.filter((_, shard) => shard % lanes === lane),
  ...GLOBAL_TOPICS.filter((_, index) => index % lanes === lane),
];
