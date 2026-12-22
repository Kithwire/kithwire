import { Context, Data, Duration, Effect, FiberMap, Layer } from "effect";
import type { UserIdentity } from "./connection";
import { Connections } from "./connections";

const TYPING_EXPIRY = Duration.seconds(5);

class TypingKey extends Data.Class<{
  readonly applicationId: string;
  readonly userId: string;
  readonly channelId: string;
}> {}

// Typing indicators are relayed to the rest of the channel and never stored.
// Someone who starts typing and goes quiet is announced as stopped after the
// expiry.
export class Typing extends Context.Service<
  Typing,
  {
    update(
      user: UserIdentity,
      channelId: string,
      isTyping: boolean,
    ): Effect.Effect<void>;
    // A connection of the user closed (and is already unregistered): unless
    // another of theirs is open, their pending expiries no longer announce.
    disconnected(user: UserIdentity): Effect.Effect<void>;
  }
>()("@kithwire/gateway/ws/Typing") {
  static readonly layer = Layer.effect(
    Typing,
    Effect.gen(function* () {
      const connections = yield* Connections;
      const expiries = yield* FiberMap.make<TypingKey>();

      const announce = (userId: string, channelId: string, isTyping: boolean) =>
        connections.broadcastToChannelExcept(channelId, userId, {
          type: "typing.update",
          channel_id: channelId,
          user_id: userId,
          is_typing: isTyping,
        });

      const update = Effect.fnUntraced(function* (
        { applicationId, userId }: UserIdentity,
        channelId: string,
        isTyping: boolean,
      ) {
        const key = new TypingKey({ userId, channelId, applicationId });
        yield* FiberMap.remove(expiries, key);
        yield* announce(userId, channelId, isTyping);
        if (!isTyping) return;
        yield* FiberMap.run(
          expiries,
          key,
          Effect.sleep(TYPING_EXPIRY).pipe(
            Effect.andThen(announce(userId, channelId, false)),
          ),
        );
      });

      const disconnected = Effect.fn("Typing.disconnected")(function* (
        user: UserIdentity,
      ) {
        if (yield* connections.isUserOnline(user)) return;
        for (const [key] of [...expiries]) {
          if (
            key.userId === user.userId &&
            key.applicationId === user.applicationId
          )
            yield* FiberMap.remove(expiries, key);
        }
      });

      return Typing.of({ update, disconnected });
    }),
  );
}
