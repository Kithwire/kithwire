import { SessionAuth } from "../src/auth/session-auth";
import { ParticipantRepository } from "../src/db/participants";
import { ConnectionSetup } from "../src/ws/connection-setup";
import { makeTestConnection } from "./helpers/test-connection";
import { RecordSocket } from "./helpers/record-socket";
import { assert, beforeAll, layer } from "@effect/vitest";
import type { ServerFrame } from "@kithwire/chat-core";
import { Deferred, Effect, Layer } from "effect";
import { IdentityRepository } from "../src/db/identities";
import { ChannelRepository } from "../src/db/channels";
import { Metrics } from "../src/observability/metrics";
import { Presence } from "../src/presence/presence";
import { openTestRecord } from "./helpers/registered-record";
import { recordServices } from "./helpers/record-services";
import { Connections } from "../src/ws/connections";
import { FrameHandlers } from "../src/ws/frame-handlers";
import { resetDatabase } from "./helpers/database";
import { captureLogs } from "./helpers/effect-logs";
import { gaugeValue } from "./helpers/metrics";

const LISTENER_TOPICS = "kithwire_listener_topics";
const FRAME_DEADLINE = "10 seconds";
const LIFECYCLE_USER = { applicationId: "default", userId: "lifecycle-user" };

const realServices = recordServices;

const createChannel = (userId: string) =>
  Effect.gen(function* () {
    const channels = yield* ChannelRepository;
    yield* (yield* IdentityRepository).upsertUser("default", userId, {});
    return yield* channels.create(
      "lifecycle-test",
      {},
      [{ userId, role: "member" }],
      "default",
    );
  });

const openConnection = openTestRecord;

const nextFrame = (connection: { next: Effect.Effect<unknown> }) =>
  connection.next.pipe(Effect.timeout(FRAME_DEADLINE));

const nextFrameOfType = (
  connection: { next: Effect.Effect<ServerFrame> },
  type: ServerFrame["type"],
) =>
  connection.next.pipe(
    Effect.repeat({ until: (frame) => frame.type === type }),
    Effect.timeout(FRAME_DEADLINE),
  );

beforeAll(resetDatabase);

layer(realServices, { timeout: "30 seconds", excludeTestServices: true })(
  "connection lifecycle",
  (it) => {
    it.effect(
      "registers until release and unregisters on close without changing topics",
      () =>
        Effect.gen(function* () {
          const connections = yield* Connections;
          const metrics = yield* Metrics;
          yield* createChannel("lifecycle-user");
          const listened = yield* gaugeValue(metrics, LISTENER_TOPICS);
          const { connection, close } = yield* openConnection("lifecycle-user");

          yield* nextFrameOfType(connection, "presence.update");
          // The channel's own participant.joined may arrive meanwhile: its
          // fan-out reads the participant row.
          assert.deepStrictEqual(
            connection.frames
              .map((frame) => frame.type)
              .filter((type) => type !== "participant.joined"),
            ["connection.established", "presence.update"],
          );
          assert.isTrue(yield* connections.isUserOnline(LIFECYCLE_USER));
          assert.strictEqual(
            yield* gaugeValue(metrics, LISTENER_TOPICS),
            listened,
          );

          yield* close;
          assert.isFalse(yield* connections.isUserOnline(LIFECYCLE_USER));
          assert.strictEqual(
            yield* gaugeValue(metrics, LISTENER_TOPICS),
            listened,
          );
        }),
    );

    it.effect(
      "establishes the connection and enables frame handling while presence work is blocked",
      () =>
        Effect.gen(function* () {
          yield* createChannel("slow-presence-user");
          const presence = yield* Presence;
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const delayed = Layer.succeed(
            Presence,
            Presence.of({
              ...presence,
              connected: () =>
                Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                ),
            }),
          );
          const { connection, receive, close } = yield* openConnection(
            "slow-presence-user",
          ).pipe(Effect.provide(delayed), Effect.timeout("1 second"));
          yield* Deferred.await(started).pipe(Effect.timeout("1 second"));
          assert.deepStrictEqual(
            connection.frames.map((frame) => frame.type),
            ["connection.established"],
          );
          assert.strictEqual(typeof receive, "function");
          yield* Deferred.succeed(release, undefined);
          yield* close;
        }),
    );

    it.effect(
      "orders Stream frames by their decoded type, not by text inside other frames",
      () =>
        Effect.gen(function* () {
          const channel = yield* createChannel("ordering-user");
          const handlers = yield* FrameHandlers;
          const streaming = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const sent = yield* Deferred.make<void>();
          const blockingStream = Layer.succeed(
            FrameHandlers,
            FrameHandlers.of({
              ...handlers,
              "stream.update": () =>
                Deferred.succeed(streaming, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                ),
              "message.send": () => Deferred.succeed(sent, undefined),
            }),
          );
          const { receive, close } = yield* openConnection(
            "ordering-user",
          ).pipe(Effect.provide(blockingStream));

          yield* receive(
            JSON.stringify({
              type: "stream.update",
              channel_id: channel.id,
              stream_id: crypto.randomUUID(),
              kind: "text",
              text: "thinking",
            }),
          );
          yield* Deferred.await(streaming).pipe(Effect.timeout(FRAME_DEADLINE));
          yield* receive(
            JSON.stringify({
              type: "message.send",
              ref: "mentions-a-stream",
              channel_id: channel.id,
              client_msg_id: crypto.randomUUID(),
              content: "hello",
              metadata: { type: "stream.update" },
            }),
          );

          yield* Deferred.await(sent).pipe(Effect.timeout(FRAME_DEADLINE));
          yield* Deferred.succeed(release, undefined);
          yield* close;
        }),
    );

    it.effect(
      "refuses a message.send to a channel the user is not in with 4003 and the ref",
      () =>
        Effect.gen(function* () {
          const other = yield* createChannel("someone-else");
          const { connection, receive, close } =
            yield* openConnection("outsider");
          yield* nextFrame(connection);

          yield* receive(
            JSON.stringify({
              type: "message.send",
              ref: "not-a-member",
              channel_id: other.id,
              client_msg_id: crypto.randomUUID(),
              content: "hello",
            }),
          );

          assert.deepStrictEqual(yield* nextFrame(connection), {
            type: "error",
            ref: "not-a-member",
            code: 4003,
            message: "Not a participant",
          });
          yield* close;
        }),
    );

    it.effect(
      "rejects a missing channel even when stale memory says the user is a member",
      () => {
        const logs = captureLogs();
        return Effect.gen(function* () {
          const connections = yield* Connections;
          const { connection, receive, close } =
            yield* openConnection("unlucky-user");
          yield* nextFrame(connection);
          // The policy boundary checks the current row before inserting.
          const missingChannel = crypto.randomUUID();
          yield* connections.addChannelMember(missingChannel, {
            applicationId: "default",
            userId: "unlucky-user",
          });

          yield* receive(
            JSON.stringify({
              type: "message.send",
              ref: "boom",
              channel_id: missingChannel,
              client_msg_id: crypto.randomUUID(),
              content: "hello",
            }),
          );

          // The join may also bring a channel.capabilities frame, in any order.
          assert.deepStrictEqual(yield* nextFrameOfType(connection, "error"), {
            type: "error",
            ref: "boom",
            code: 4004,
            message: "Channel not found",
          });
          assert.isFalse(
            logs.entries.some(
              (entry) => entry.message === "frame handler failed",
            ),
          );
          yield* close;
        }).pipe(Effect.provide(logs.layer));
      },
    );
  },
);

layer(recordServices, { timeout: "30 seconds", excludeTestServices: true })(
  "connection setup when memberships cannot be loaded",
  (it) => {
    it.effect(
      "logs the cause, closes with retryable 1011 and registers nothing",
      () => {
        const logs = captureLogs();
        return Effect.gen(function* () {
          const connection = yield* makeTestConnection("no-memberships");
          const auth = yield* SessionAuth;
          const participants = yield* ParticipantRepository;
          const setup = yield* ConnectionSetup.pipe(
            Effect.provide(
              ConnectionSetup.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    Layer.succeed(SessionAuth, {
                      ...auth,
                      verify: () => Effect.succeed(connection.principal),
                    }),
                    Layer.succeed(ParticipantRepository, {
                      ...participants,
                      getUserMemberships: () =>
                        Effect.die(new Error("database is down")),
                    }),
                  ),
                ),
              ),
            ),
          );
          const socket = new RecordSocket();
          yield* setup.accept({
            token: "test",
            upgrade: (opened) => Effect.sync(() => opened(socket)),
            refuse: () => assert.fail("Expected an upgraded setup failure"),
          });
          assert.deepStrictEqual(socket.closes, [
            { code: 1011, reason: "Failed to load memberships" },
          ]);
          assert.deepStrictEqual(socket.frames, []);
          assert.strictEqual(yield* (yield* Connections).totalConnections, 0);
          const logged = logs.entries.find(
            (entry) => entry.message === "Connection setup failed",
          );
          assert.deepStrictEqual(
            { level: logged?.level, cause: logged?.cause },
            { level: "Error", cause: true },
          );
          socket.peerClose();
        }).pipe(Effect.provide(logs.layer));
      },
    );
  },
);
