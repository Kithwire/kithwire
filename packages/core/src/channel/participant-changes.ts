import type { ClientAction } from "../protocol/client-actions";
import type { ChatClient } from "../client/types";
import type { Channel, Participant } from "../types/channel";

export type ParticipantChange = { userId: string } & (
  | { kind: "joined"; participant: Participant }
  | { kind: "updated"; role: string; participant?: Participant }
  | { kind: "left" }
);
export type VersionedParticipantChange = ParticipantChange & {
  version: number;
};

export function subscribeParticipants(
  client: ChatClient,
  channelId: string,
  record: (change: ParticipantChange) => void,
) {
  const joined = client.onParticipantJoined((id, participant) => {
    if (id === channelId)
      record({ kind: "joined", userId: participant.userId, participant });
  });
  const left = client.onParticipantLeft((id, userId) => {
    if (id === channelId) record({ kind: "left", userId });
  });
  const updated = client.onParticipantUpdated?.(
    (id, userId, role, participant) => {
      if (id === channelId)
        record({ kind: "updated", userId, role, participant });
    },
  );
  return () => {
    joined();
    left();
    updated?.();
  };
}

export function applyParticipantChange(
  channel: Channel,
  change: ParticipantChange,
): Channel {
  const known = channel.participants.some(
    (participant) => participant.userId === change.userId,
  );
  if (change.kind === "left")
    return known
      ? {
          ...channel,
          participants: channel.participants.filter(
            (participant) => participant.userId !== change.userId,
          ),
        }
      : channel;
  if (!known)
    return change.kind === "joined"
      ? {
          ...channel,
          participants: [...channel.participants, change.participant],
        }
      : channel;
  // The event carries the stored participant (role, metadata and so the
  // Agent designation, joined_at) but not presence, which is tracked apart.
  const stored = change.participant;
  const update = (known: Participant): Participant =>
    stored
      ? {
          ...known,
          ...stored,
          isOnline: known.isOnline,
          presenceKnown: known.presenceKnown,
        }
      : {
          ...known,
          role: change.kind === "updated" ? change.role : known.role,
        };
  return {
    ...channel,
    participants: channel.participants.map((participant) =>
      participant.userId === change.userId ? update(participant) : participant,
    ),
  };
}

export function reconcileSnapshot(
  snapshot: Channel,
  changes: Iterable<VersionedParticipantChange>,
  started: number,
  capabilities?: { version: number; values: ClientAction[] },
) {
  let next = snapshot;
  for (const change of changes) {
    if (change.version > started) next = applyParticipantChange(next, change);
  }
  return capabilities && capabilities.version > started
    ? { ...next, myCapabilities: capabilities.values }
    : next;
}
