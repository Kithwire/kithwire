import { Clock, Effect } from "effect";
import { ChannelRepository } from "../db/channels";
import { SessionRepository } from "../db/sessions";
import { logFailureCause } from "../observability/failure-cause";
import type { DeliveryAuthorization, DeliveryChannel } from "./access";
import { capabilities, type SessionPrincipal } from "./policy";

export const makePersistedDelivery = Effect.gen(function* () {
  const channels = yield* ChannelRepository;
  const sessions = yield* SessionRepository;
  return Effect.fnUntraced(function* (
    principals: ReadonlyArray<SessionPrincipal>,
    channelIds: ReadonlyArray<string>,
  ): Effect.fn.Return<DeliveryAuthorization> {
    const active = yield* sessions.activePrincipals(
      principals,
      yield* Clock.currentTimeMillis,
    );
    const resources = new Map<string, DeliveryChannel>();
    const unavailableChannels = new Set<string>();
    const uniqueChannels = [...new Set(channelIds)];
    // One statement observes app policy, channel state and the
    // recipients' memberships together. No snapshot is reused across
    // broadcast frames.
    const loaded = yield* channels
      .deliveryResources(
        uniqueChannels,
        [...active].map((p) => p.applicationId),
        [...active].map((p) => p.userId),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            for (const id of uniqueChannels) unavailableChannels.add(id);
            yield* logFailureCause(
              "Broadcast channel authorization failed",
              cause,
            );
            return [];
          }),
        ),
      );
    for (const channel of loaded) {
      // Capabilities depend on policy, channel status and the explicit
      // admin flag. Every member in each role shares this computation.
      const member = capabilities(channel.policy, false, channel.status);
      const admin = capabilities(channel.policy, true, channel.status);
      resources.set(channel.id, {
        applicationId: channel.application_id,
        members: new Map([
          ...channel.member_ids.map((id) => [id, member] as const),
          ...channel.admin_ids.map((id) => [id, admin] as const),
        ]),
      });
    }
    return { active, channels: resources, unavailableChannels };
  });
});
