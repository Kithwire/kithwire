import { AuthorizationSnapshots } from "../../auth/authorization-snapshots";
import { Effect, Option } from "effect";
import { GatewayConfig } from "../../config";
import { IdentityRepository } from "../../db/identities";
import {
  type ParticipantDetails,
  ParticipantRepository,
} from "../../db/participants";
import type { NewParticipant } from "../api/channels-api";
import { BadRequest, ChannelFull } from "../api/rest-errors";

type ParticipantRequest = typeof NewParticipant.Type;

const details = (participant: ParticipantRequest): ParticipantDetails => ({
  userId: participant.user_id,
  role: participant.role,
  metadata: participant.metadata,
});

// The participant checks client and Admin API routes share.
export const makeChannelMembers = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const identities = yield* IdentityRepository;
  const participants = yield* ParticipantRepository;
  const { channelMaxMembers } = yield* GatewayConfig;

  const channelFull = () =>
    new ChannelFull({
      error: `Channel is full: a channel has at most ${channelMaxMembers} members`,
      max_members: channelMaxMembers,
    });

  // A participant a request names must be a user of the application.
  const requireUser = Effect.fn("ChannelMembers.requireUser")(function* (
    applicationId: string,
    userId: string,
  ) {
    if (Option.isNone(yield* identities.user(applicationId, userId)))
      return yield* new BadRequest({
        error: "Participant is unknown in this application",
      });
  });

  // The members a new channel starts with: distinct users of the application,
  // no more than a channel may have.
  const requireMembers = Effect.fn("ChannelMembers.requireMembers")(function* (
    applicationId: string,
    members: ReadonlyArray<ParticipantRequest>,
  ) {
    const ids = members.map((participant) => participant.user_id);
    if (new Set(ids).size !== ids.length)
      return yield* new BadRequest({ error: "Duplicate participant" });
    if (ids.length > channelMaxMembers) return yield* channelFull();
    for (const id of ids) yield* requireUser(applicationId, id);
    return members.map(details);
  });

  // Adds a user of the application to the channel while it has room.
  const add = Effect.fn("ChannelMembers.add")(
    function* (
      applicationId: string,
      channelId: string,
      member: ParticipantRequest,
    ) {
      yield* requireUser(applicationId, member.user_id);
      yield* participants.add(channelId, details(member), channelMaxMembers);
      snapshots.invalidate(applicationId, channelId);
    },
    Effect.catchTag("ChannelMemberLimitReached", () =>
      Effect.fail(channelFull()),
    ),
  );

  return { requireMembers, add };
});
