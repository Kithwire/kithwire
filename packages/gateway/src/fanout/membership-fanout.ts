import type { ServerFrame } from "@kithwire/chat-core";
import { Effect, Option } from "effect";
import { ParticipantRepository } from "../db/participants";
import { Connections } from "../ws/connections";
import type { MembershipChanged } from "./notification-payloads";

// Keeps the in-memory membership current and tells the channel's members.
// A join or role change carries the participant as stored; when they have
// left again by the time it is read, the participant.left that follows says so.
// A change numbered `asOf` leaves alone the sockets whose last
// read of their memberships already includes it.
export const makeMembershipFanout = Effect.gen(function* () {
  const connections = yield* Connections;
  const participants = yield* ParticipantRepository;

  const announce = Effect.fn("MembershipFanout.announce")(function* (
    type: "participant.joined" | "participant.updated",
    { channel_id, user_id }: MembershipChanged,
  ) {
    const stored = yield* participants.findActive(channel_id, user_id);
    if (Option.isNone(stored)) return;
    const frame: ServerFrame = {
      type,
      channel_id,
      user_id,
      role: stored.value.role,
      joined_at: stored.value.joined_at.toISOString(),
      metadata: stored.value.metadata ?? {},
    };
    yield* connections.broadcastToChannel(channel_id, frame);
  });

  const apply = Effect.fn("MembershipFanout.apply")(function* (
    change: MembershipChanged,
    asOf?: number,
  ) {
    const { channel_id, user_id } = change;
    const user = { applicationId: change.application_id, userId: user_id };
    switch (change.action) {
      case "joined":
        yield* connections.addChannelMember(
          channel_id,
          user,
          { activation: change.activation, joinedAt: change.joined_at },
          asOf,
        );
        return yield* announce("participant.joined", change);
      case "left": {
        const removed = yield* connections.removeChannelMember(
          channel_id,
          user,
          change.activation,
          asOf,
        );
        // Notify the departing user's removed sockets that their channel
        // capabilities are now empty so inbox lists drop the channel live.
        for (const connection of removed) {
          yield* connection
            .send({
              type: "channel.capabilities",
              channel_id,
              capabilities: [],
            })
            .pipe(Effect.catchCause(() => Effect.void));
        }
        yield* connections.broadcastToChannel(channel_id, {
          type: "participant.left",
          channel_id,
          user_id,
        });
        return;
      }
      case "updated":
        return yield* announce("participant.updated", change);
    }
  });

  return { apply };
});
