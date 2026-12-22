import { Clock, Effect, Option } from "effect";
import { SessionRepository } from "../db/sessions";
import { logFailureCause } from "../observability/failure-cause";
import type { DeliveryAuthorization, DeliveryChannel } from "./access";
import { AuthorizationSnapshots } from "./authorization-snapshots";
import { capabilities, type SessionPrincipal } from "./policy";
import { AuthorizationChanged } from "./generation-cache";
import { RevokedSessions } from "./revoked-sessions";

const makeChannelAuthorization = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  return Effect.fnUntraced(function* (
    id: string,
    applications: ReadonlySet<string>,
    cached = true,
  ) {
    const channelCurrent = snapshots.captureChannel(id);
    const channel = yield* (cached ? snapshots : snapshots.uncached).channel(
      id,
    );
    if (
      Option.isNone(channel) ||
      !applications.has(channel.value.application_id)
    )
      return undefined;
    const current = snapshots.capture(channel.value.application_id, id);
    const policy = yield* (cached ? snapshots : snapshots.uncached).application(
      channel.value.application_id,
    );
    if (cached && (!channelCurrent() || !current()))
      return yield* new AuthorizationChanged();
    if (Option.isNone(policy)) return undefined;
    const member = capabilities(policy.value, false, channel.value.status);
    const admin = capabilities(policy.value, true, channel.value.status);
    return {
      current: cached
        ? current
        : snapshots.capture(channel.value.application_id, id),
      resource: {
        applicationId: channel.value.application_id,
        members: new Map(
          channel.value.participants.map((p) => [
            p.user_id,
            p.is_admin ? admin : member,
          ]),
        ),
      } satisfies DeliveryChannel,
    };
  });
});

export const makeSnapshotDelivery = Effect.gen(function* () {
  const sessions = yield* SessionRepository;
  const revoked = yield* RevokedSessions;
  const channelAuthorization = yield* makeChannelAuthorization;

  return Effect.fnUntraced(function* (
    principals: ReadonlyArray<SessionPrincipal>,
    channelIds: ReadonlyArray<string>,
  ): Effect.fn.Return<DeliveryAuthorization> {
    const now = yield* Clock.currentTimeMillis;
    const eligible = principals.filter(
      (p) => p.expiresAt > now && !revoked.isRevoked(p),
    );
    const requireRead = new Set(eligible.filter((p) => revoked.needsRead(p)));
    const persisted = yield* sessions.activePrincipals([...requireRead], now);
    const active = new Set(
      eligible.filter((p) => !requireRead.has(p) || persisted.has(p)),
    );
    const resources = new Map<string, DeliveryChannel>();
    const fences = new Map<string, () => boolean>();
    const unavailableChannels = new Set<string>();
    const applications = new Set([...active].map((p) => p.applicationId));
    for (const id of new Set(channelIds)) {
      yield* Effect.gen(function* () {
        const authorized = yield* channelAuthorization(id, applications).pipe(
          Effect.catchTag("AuthorizationChanged", () =>
            channelAuthorization(id, applications, false),
          ),
        );
        if (authorized) {
          resources.set(id, authorized.resource);
          fences.set(id, authorized.current);
        }
      }).pipe(
        Effect.catchCause((cause) => {
          unavailableChannels.add(id);
          return logFailureCause(
            "Broadcast channel authorization failed",
            cause,
          );
        }),
      );
    }
    return {
      active,
      channels: resources,
      unavailableChannels,
      isRevoked: (principal) => revoked.isRevoked(principal),
      isCurrent: (id) => fences.get(id)?.() ?? true,
    };
  });
});
