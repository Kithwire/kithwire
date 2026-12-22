import {
  type DeliveryAuthorization,
  deliveryDecision,
  sessionIsActive,
} from "../auth/access";
import type { SessionPrincipal } from "../auth/policy";

// send: write the frame. revoke: the session ended, close the socket.
// retry: authorization changed or could not be read since it was snapshot.
// skip: the socket may not read any of the frame's channels.
export type RecipientDecision = "send" | "revoke" | "retry" | "skip";

export interface Recipient {
  readonly principal: SessionPrincipal;
  // The frame's channels through which this socket hears it.
  readonly channels: ReadonlyArray<string>;
  isParticipant(channelId: string): boolean;
  // No authorization change for the channel was processed since the read.
  isCurrent(channelId: string): boolean;
}

export const recipientDecision = (
  authorization: DeliveryAuthorization,
  recipient: Recipient,
  now: number,
): RecipientDecision => {
  const { principal, channels } = recipient;
  if (!sessionIsActive(authorization, principal, now)) return "revoke";
  let changed = false;
  for (const id of channels) {
    if (!recipient.isParticipant(id)) continue;
    if (authorization.isCurrent?.(id) === false || !recipient.isCurrent(id)) {
      changed = true;
      continue;
    }
    if (deliveryDecision(authorization, principal, id, now) === "deliver")
      return "send";
  }
  const unavailable = channels.some((id) =>
    authorization.unavailableChannels.has(id),
  );
  return changed || unavailable ? "retry" : "skip";
};
