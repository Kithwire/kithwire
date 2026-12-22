import { Context, Duration, Effect, FiberMap, Layer } from "effect";
import { identityKey } from "../auth/policy";
import { GatewayConfig } from "../config";
import { ParticipantRepository } from "../db/participants";
import type { UserIdentity } from "../ws/connection";
import { Connections } from "../ws/connections";

export class Presence extends Context.Service<
  Presence,
  {
    connected(
      user: UserIdentity,
      channelIds: ReadonlySet<string>,
    ): Effect.Effect<void>;
    disconnected(user: UserIdentity): Effect.Effect<void>;
  }
>()("@kithwire/gateway/presence/Presence") {
  static readonly layer = Layer.effect(
    Presence,
    Effect.gen(function* () {
      const { wsHeartbeatMs } = yield* GatewayConfig;
      const connections = yield* Connections;
      const participants = yield* ParticipantRepository;
      const graces = yield* FiberMap.make<string>();
      const announce = (
        { userId }: UserIdentity,
        channelIds: ReadonlyArray<string>,
        status: "online" | "offline",
      ) =>
        connections.broadcastToChannels(channelIds, {
          type: "presence.update",
          user_id: userId,
          status,
        });
      const announceOfflineUnlessBack = Effect.fn("Presence.announceOffline")(
        function* (user: UserIdentity) {
          if (yield* connections.isUserOnline(user)) return;
          const channelIds = yield* participants.getUserChannelIds(
            user.userId,
            user.applicationId,
          );
          yield* announce(user, channelIds, "offline");
        },
      );
      const connected = Effect.fn("Presence.connected")(function* (
        user: UserIdentity,
        channelIds: ReadonlySet<string>,
      ) {
        yield* FiberMap.remove(
          graces,
          identityKey(user.applicationId, user.userId),
        );
        yield* announce(user, [...channelIds], "online");
      });
      const disconnected = Effect.fn("Presence.disconnected")(function* (
        user: UserIdentity,
      ) {
        if (yield* connections.isUserOnline(user)) return;
        yield* FiberMap.run(
          graces,
          identityKey(user.applicationId, user.userId),
          Effect.sleep(Duration.millis(wsHeartbeatMs)).pipe(
            Effect.andThen(announceOfflineUnlessBack(user)),
          ),
        );
      });
      return Presence.of({ connected, disconnected });
    }),
  );
}
