import type { Fixture } from "../fixture";
import { EMPTY_PLAN } from "../plan";
import { connectAll, finish, sustain } from "./phases";
import { type Scenario, TRAFFIC_SLOS } from "./types";

function room(fixture: Fixture) {
  const channel = fixture.channels[0];
  if (fixture.shape.kind !== "room" || !channel)
    throw new Error(
      "S3 needs a room fixture: load:provision --channel-shape room:<members> --channels 1",
    );
  return channel;
}

export const bigRoom: Scenario = {
  title:
    "S3 big room: the members of the fixture's first room connect; --senders of them send --rate messages/min into it",
  participants(fixture) {
    const members = new Set(room(fixture).members);
    return fixture.users.filter((user) => members.has(user.id));
  },
  async run(session, options) {
    const notes: string[] = [];
    const channel = room(session.fixture);
    await connectAll(session, options, notes);
    const senders = channel.members
      .filter((id) => session.connected.has(id))
      .slice(0, options.roomSenders)
      .map((userId) => ({
        userId,
        channels: [channel.id],
        messagesPerMin: options.ratePerMin,
        cohort: "normal" as const,
      }));
    notes.push(
      `Room of ${channel.members.length} members, ${session.connected.size} connected: each message fans out to ${session.connected.size - 1} recipients`,
    );
    const window = await sustain(
      session,
      { ...EMPTY_PLAN, senders },
      options.durationMs,
    );
    await finish(session, options, notes);
    return { applicable: TRAFFIC_SLOS, notes, window };
  },
};
