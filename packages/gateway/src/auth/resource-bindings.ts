import { Context, Effect, Layer, Option, Schema } from "effect";
import { MessageRepository } from "../db/messages";
import { isUploadKey } from "../s3/storage-keys";

export class InvalidReference extends Schema.TaggedError<InvalidReference>()(
  "InvalidReference",
  { reason: Schema.String },
) {}
export class ResourceBindings extends Context.Service<
  ResourceBindings,
  {
    require(
      applicationId: string,
      channelId: string,
      parentId?: number,
      keys?: ReadonlyArray<string>,
    ): Effect.Effect<void, InvalidReference>;
  }
>()("@kithwire/gateway/auth/ResourceBindings") {
  static readonly layer = Layer.effect(
    ResourceBindings,
    Effect.gen(function* () {
      const messages = yield* MessageRepository;
      return ResourceBindings.of({
        require: Effect.fn("ResourceBindings.require")(function* (
          app: string,
          channel: string,
          parent?: number,
          keys: ReadonlyArray<string> = [],
        ) {
          if (parent !== undefined) {
            const message = yield* messages.getById(parent);
            if (Option.isNone(message) || message.value.channel_id !== channel)
              return yield* new InvalidReference({
                reason:
                  "Referenced message belongs to another channel or does not exist",
              });
          }
          for (const key of keys) {
            if (!isUploadKey(app, channel, key))
              return yield* new InvalidReference({
                reason:
                  "Attachment key must belong to this application and channel",
              });
          }
        }),
      });
    }),
  );
}
