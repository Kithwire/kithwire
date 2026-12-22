import type { ClientAction } from "@kithwire/chat-core";
import { Context, Effect, Layer } from "effect";
import { makeRequire, type AccessTarget } from "./access-request";
import { AuthorizationSnapshots } from "./authorization-snapshots";
import { makePersistedDelivery } from "./persisted-delivery";
import type { SessionPrincipal } from "./policy";
import type { AuthDenied } from "./session-auth";
import { makeSnapshotDelivery } from "./snapshot-delivery";
export type { AccessTarget } from "./access-request";

export interface DeliveryChannel {
  readonly applicationId: string;
  // Members and their capabilities; the persisted batch can restrict this
  // map to the principals asked about.
  readonly members: ReadonlyMap<string, ReadonlyArray<ClientAction>>;
}
export interface DeliveryAuthorization {
  readonly active: ReadonlySet<SessionPrincipal>;
  readonly isRevoked?: (principal: SessionPrincipal) => boolean;
  readonly isCurrent?: (channelId: string) => boolean;
  readonly channels: ReadonlyMap<string, DeliveryChannel>;
  readonly unavailableChannels: ReadonlySet<string>;
}

// What this authorization permits in the channel; empty for a nonmember
// or a member without read access.
export const memberCapabilities = (
  authorization: DeliveryAuthorization,
  principal: SessionPrincipal,
  channelId: string,
): ReadonlyArray<ClientAction> => {
  const resource = authorization.channels.get(channelId);
  const allowed =
    resource?.applicationId === principal.applicationId
      ? (resource.members.get(principal.userId) ?? [])
      : [];
  return allowed.includes("channel.read") ? allowed : [];
};

// Whether the session was active when `authorization` was read and has not
// expired or been notified revoked since.
export const sessionIsActive = (
  authorization: DeliveryAuthorization,
  principal: SessionPrincipal,
  now: number,
): boolean =>
  authorization.active.has(principal) &&
  principal.expiresAt > now &&
  !authorization.isRevoked?.(principal);

export type DeliveryDecision = "deliver" | "revoked" | "unavailable" | "denied";

// Whether a frame of a channel may reach a principal's socket now.
export const deliveryDecision = (
  authorization: DeliveryAuthorization,
  principal: SessionPrincipal,
  channelId: string,
  now: number,
): DeliveryDecision => {
  if (!sessionIsActive(authorization, principal, now)) return "revoked";
  if (
    authorization.isCurrent?.(channelId) === false ||
    authorization.unavailableChannels.has(channelId)
  )
    return "unavailable";
  return memberCapabilities(authorization, principal, channelId).length > 0
    ? "deliver"
    : "denied";
};

export class Access extends Context.Service<
  Access,
  {
    require(
      principal: SessionPrincipal,
      action: ClientAction,
      target: AccessTarget,
    ): Effect.Effect<ReadonlyArray<ClientAction>, AuthDenied>;
    delivery(
      principals: ReadonlyArray<SessionPrincipal>,
      channelIds: ReadonlyArray<string>,
    ): Effect.Effect<DeliveryAuthorization>;
  }
>()("@kithwire/gateway/auth/Access") {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function* () {
      const snapshots = yield* AuthorizationSnapshots;
      const snapshotDelivery = yield* makeSnapshotDelivery;
      const require = yield* makeRequire;
      const delivery = yield* makePersistedDelivery;
      return Access.of({
        require,
        delivery: snapshots.enabled ? snapshotDelivery : delivery,
      });
    }),
  );
}
