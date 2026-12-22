import { assert, beforeAll, layer } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Tracer } from "effect";
import { IdentityRepository } from "../src/db/identities";
import { ChannelRepository } from "../src/db/channels";
import type { NewMessage } from "../src/db/message-queries";
import { DuplicateClientMsgId, MessageRepository } from "../src/db/messages";
import { servicesLayer } from "../src/gateway-layer";
import { resetDatabase } from "./helpers/database";
import { testConfig } from "./helpers/gateway";

const newMessage = (
  channelId: string,
  clientMsgId = crypto.randomUUID(),
): NewMessage => ({
  channelId,
  senderId: "repo-user",
  type: "text",
  content: "hello",
  metadata: { seen: [1, 2] },
  clientMsgId,
});

const createChannel = Effect.gen(function* () {
  const channels = yield* ChannelRepository;
  yield* (yield* IdentityRepository).upsertUser("default", "repo-user", {});
  return yield* channels.create(
    "repository-test",
    { topic: "t" },
    [{ userId: "repo-user", role: "member" }],
    "default",
  );
});

beforeAll(resetDatabase);

layer(servicesLayer(testConfig()), { timeout: "30 seconds" })(
  "repositories",
  (it) => {
    it.effect("decode rows into numeric ids, Dates and plain metadata", () =>
      Effect.gen(function* () {
        const messages = yield* MessageRepository;
        const channel = yield* createChannel;
        const row = yield* messages.insert(newMessage(channel.id));
        assert.strictEqual(typeof row.id, "number");
        assert.instanceOf(row.created_at, Date);
        assert.deepStrictEqual(row.metadata, { seen: [1, 2] });
        assert.deepStrictEqual(channel.metadata, { topic: "t" });
        assert.lengthOf(channel.participants, 1);
      }),
    );

    it.effect(
      "fail an insert of a known client_msg_id with DuplicateClientMsgId",
      () =>
        Effect.gen(function* () {
          const messages = yield* MessageRepository;
          const channel = yield* createChannel;
          const clientMsgId = crypto.randomUUID();
          yield* messages.insert(newMessage(channel.id, clientMsgId));
          const error = yield* messages
            .insert(newMessage(channel.id, clientMsgId))
            .pipe(Effect.flip);
          assert.instanceOf(error, DuplicateClientMsgId);
          assert.strictEqual(error.clientMsgId, clientMsgId);
        }),
    );

    it.effect("turn any other database failure into a defect", () =>
      Effect.gen(function* () {
        const messages = yield* MessageRepository;
        const exit = yield* messages
          .insert(newMessage(crypto.randomUUID()))
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(exit));
        if (Exit.isFailure(exit)) {
          assert.isTrue(Cause.hasDies(exit.cause));
          assert.isFalse(Cause.hasFails(exit.cause));
        }
      }),
    );

    it.effect("return Option.none for rows that do not exist", () =>
      Effect.gen(function* () {
        const channels = yield* ChannelRepository;
        const messages = yield* MessageRepository;
        assert.isTrue(Option.isNone(yield* channels.get(crypto.randomUUID())));
        assert.isTrue(Option.isNone(yield* messages.getById(2_000_000_000)));
        assert.isTrue(
          Option.isNone(
            yield* channels.update(crypto.randomUUID(), { status: "ended" }),
          ),
        );
      }),
    );

    it.effect("sync reads 20 channels with a single SQL statement", () =>
      Effect.gen(function* () {
        const channels = yield* ChannelRepository;
        const messages = yield* MessageRepository;
        const cursors = yield* Effect.forEach(Array.from({ length: 20 }), () =>
          Effect.gen(function* () {
            const channel = yield* channels.create(
              "sync-batch",
              {},
              [],
              "default",
            );
            yield* messages.insert(newMessage(channel.id));
            return { channelId: channel.id, lastMsgId: 0 };
          }),
        );
        const spanNames: Array<string> = [];
        const recordingTracer = Tracer.make({
          span: (options) => {
            spanNames.push(options.name);
            return new Tracer.NativeSpan(options);
          },
        });
        const batches = yield* messages
          .sync(cursors)
          .pipe(Effect.withTracer(recordingTracer));
        assert.strictEqual(batches.size, 20);
        for (const batch of batches.values())
          assert.lengthOf(batch.messages, 1);
        assert.deepStrictEqual(
          spanNames.filter((name) => name === "sql.execute"),
          ["sql.execute"],
        );
      }),
    );
  },
);
