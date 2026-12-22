import { Context, Effect, Layer, Option } from "effect";
import { GatewayConfig } from "../config";
import { ChannelRepository, type ChannelAuthority } from "../db/channels";
import { IdentityRepository } from "../db/identities";
import { GenerationCache } from "./generation-cache";
import type { Policy } from "./policy";

export type { ChannelAuthority } from "../db/channels";

export const SNAPSHOT_APPLICATION_CAPACITY = 1_000;
export const SNAPSHOT_MEMBER_LIMIT = 100;

const makeCaches = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  const applications = new GenerationCache<Option.Option<Policy>>(
    SNAPSHOT_APPLICATION_CAPACITY,
    Option.isSome,
  );
  const channelCache = new GenerationCache<Option.Option<ChannelAuthority>>(
    config.authorizationSnapshotChannels,
    (value) =>
      Option.isSome(value) &&
      value.value.participants.length <= SNAPSHOT_MEMBER_LIMIT,
    {
      capacity: config.authorizationSnapshotMembers,
      weight: (value) =>
        Option.isSome(value) ? value.value.participants.length : 0,
    },
  );
  return { applications, channelCache };
});

const make = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  const channels = yield* ChannelRepository;
  const identities = yield* IdentityRepository;
  const { applications, channelCache } = yield* makeCaches;
  const enabled = config.authorizationSnapshots === "on";
  const uncached = {
    application: (id: string) =>
      identities
        .application(id)
        .pipe(Effect.map(Option.map((app) => app.policy))),
    channel: (id: string) =>
      enabled ? channels.authorization(id) : channels.get(id),
  };
  return {
    capture: (app: string, channelId?: string) => {
      if (!enabled) return () => true;
      const policyCurrent = applications.capture(app);
      const channelCurrent = channelId
        ? channelCache.capture(channelId)
        : () => true;
      return () => !enabled || (policyCurrent() && channelCurrent());
    },
    captureChannel: (id: string) => channelCache.capture(id),
    enabled,
    uncached,
    application: (id: string) =>
      enabled
        ? applications.get(id, uncached.application(id))
        : uncached.application(id),
    channel: (id: string) =>
      enabled
        ? channelCache.get(id, uncached.channel(id))
        : uncached.channel(id),
    invalidate: (app: string, channelId?: string) => {
      if (!enabled) return;
      if (channelId) channelCache.invalidate(channelId);
      else {
        applications.invalidate(app);
      }
    },
    flush: () => {
      if (!enabled) return;
      applications.clear();
      channelCache.clear();
    },
  };
});

export class AuthorizationSnapshots extends Context.Service<
  AuthorizationSnapshots,
  Effect.Success<typeof make>
>()("@kithwire/gateway/auth/AuthorizationSnapshots") {
  static readonly layer = Layer.effect(AuthorizationSnapshots, make);
}
