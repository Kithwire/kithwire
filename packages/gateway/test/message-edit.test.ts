import { assert, layer } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { MessageRepository } from "../src/db/messages";
import { servicesLayer } from "../src/gateway-layer";
import { Connections } from "../src/ws/connections";
import { makeMessageEditHandlers } from "../src/ws/handlers/message";
import { errorFrame } from "../src/ws/protocol-errors";
import { testConfig } from "./helpers/gateway";
import { makeTestConnection } from "./helpers/test-connection";

const services = Connections.layer.pipe(
  Layer.provideMerge(servicesLayer(testConfig()).pipe(Layer.orDie)),
);

// The message is gone by the time the edit runs (deleted after the
// dispatcher authorized the frame).
const vanishedMessages = Layer.effect(
  MessageRepository,
  Effect.gen(function* () {
    const messages = yield* MessageRepository;
    return MessageRepository.of({
      ...messages,
      update: () => Effect.succeed(Option.none()),
    });
  }),
);

layer(services, { excludeTestServices: true })("message edits", (it) => {
  it.effect("answer an edit of a message that is gone with 4004", () =>
    Effect.gen(function* () {
      const connection = yield* makeTestConnection("editor");
      const edits = yield* makeMessageEditHandlers.pipe(
        Effect.provide(vanishedMessages),
      );
      const refusal = yield* edits
        .update(connection, {
          type: "message.update",
          ref: "edit",
          channel_id: crypto.randomUUID(),
          message_id: 42,
          content: "edited",
        })
        .pipe(Effect.flip);
      assert.deepStrictEqual(errorFrame(refusal), {
        type: "error",
        ref: "edit",
        code: 4004,
        message: "Message not found",
      });
    }),
  );
});
