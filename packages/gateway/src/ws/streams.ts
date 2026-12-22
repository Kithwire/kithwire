import type { StreamEndStatus } from "@kithwire/chat-core";
import { Context, Data, Duration, Effect, FiberMap, Layer } from "effect";
import { GatewayConfig } from "../config";
import type { UserIdentity } from "./connection";
import { Connections } from "./connections";

class StreamKey extends Data.Class<{
  readonly applicationId: string;
  readonly userId: string;
  readonly channelId: string;
  readonly streamId: string;
}> {}

// Streams are ephemeral: relayed in memory like typing, never
// written to Postgres. A quiet Stream or its sender's last socket closing
// triggers a best-effort cancelled ending here. SDK receivers separately expire
// idle placeholders after 60s, because authorization churn can fence that ending
// after finish has already removed the server timer. No socket reconnect is
// required for transient cleanup.
export class Streams extends Context.Service<
  Streams,
  {
    // A Stream just showed activity: push its idle expiry out.
    keepAlive(
      sender: UserIdentity,
      channelId: string,
      streamId: string,
    ): Effect.Effect<void>;
    finish(
      sender: UserIdentity,
      channelId: string,
      streamId: string,
      status: StreamEndStatus,
    ): Effect.Effect<void>;
    // A connection of the user closed (and is already unregistered): unless
    // another of theirs is open to drive them, their Streams are cancelled.
    disconnected(sender: UserIdentity): Effect.Effect<void>;
  }
>()("@kithwire/gateway/ws/Streams") {
  static readonly layer = Layer.effect(
    Streams,
    Effect.gen(function* () {
      const { wsStreamExpiryMs } = yield* GatewayConfig;
      const connections = yield* Connections;
      const expiries = yield* FiberMap.make<StreamKey>();

      const announceEnded = (key: StreamKey, status: StreamEndStatus) =>
        connections.broadcastToChannelExcept(key.channelId, key.userId, {
          type: "stream.ended",
          channel_id: key.channelId,
          stream_id: key.streamId,
          status,
          sender_id: key.userId,
        });

      const keyOf = (
        { applicationId, userId }: UserIdentity,
        channelId: string,
        streamId: string,
      ) => new StreamKey({ applicationId, userId, channelId, streamId });

      const keepAlive = Effect.fnUntraced(function* (
        sender: UserIdentity,
        channelId: string,
        streamId: string,
      ) {
        const key = keyOf(sender, channelId, streamId);
        yield* FiberMap.run(
          expiries,
          key,
          Effect.sleep(Duration.millis(wsStreamExpiryMs)).pipe(
            Effect.andThen(announceEnded(key, "cancelled")),
          ),
        );
      });

      const finish = Effect.fnUntraced(function* (
        sender: UserIdentity,
        channelId: string,
        streamId: string,
        status: StreamEndStatus,
      ) {
        const key = keyOf(sender, channelId, streamId);
        yield* FiberMap.remove(expiries, key);
        yield* announceEnded(key, status);
      });

      const disconnected = Effect.fn("Streams.disconnected")(function* (
        sender: UserIdentity,
      ) {
        if (yield* connections.isUserOnline(sender)) return;
        for (const [key] of [...expiries]) {
          if (
            key.userId !== sender.userId ||
            key.applicationId !== sender.applicationId
          )
            continue;
          yield* FiberMap.remove(expiries, key);
          yield* announceEnded(key, "cancelled");
        }
      });

      return Streams.of({ keepAlive, finish, disconnected });
    }),
  );
}
