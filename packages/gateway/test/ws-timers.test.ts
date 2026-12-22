import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { Statement } from "effect/sql";
import { makeIdleBarrier } from "./helpers/idle";
import { makeStatementProbe } from "./helpers/statement-probe";
import { TestClock } from "effect/testing";
import { servicesLayer } from "../src/gateway-layer";
import { PgClient } from "@effect/sql-pg";
import { GatewayConfig } from "../src/config";
import { Metrics } from "../src/observability/metrics";
import { Presence } from "../src/presence/presence";
import { Connections } from "../src/ws/connections";
import { Streams } from "../src/ws/streams";
import { Typing } from "../src/ws/typing";
import { testConfig } from "./helpers/gateway";
import {
  framesOfType,
  nextFrameOfType,
  makeTestConnection,
  type TestConnection,
} from "./helpers/test-connection";

const STREAM_EXPIRY_MS = 4000;
const OFFLINE_GRACE_MS = 3000;
const TYPING_EXPIRY_MS = 5000;
const CHANNEL = "3f6f6a52-27f3-4d4b-a1b6-4f6a3a0c3f10";
const STREAM = "9d1c1a52-27f3-4d4b-a1b6-4f6a3a0c3f11";
const ALICE = { applicationId: "default", userId: "alice" };

class TimerIdle extends Context.Service<TimerIdle, Effect.Effect<void>>()(
  "test/TimerIdle",
) {}

const timerBarrier = Layer.suspend(() => {
  const probe = makeStatementProbe();
  const barrier = makeIdleBarrier(probe.inFlight);
  return Layer.mergeAll(
    Layer.succeed(TimerIdle, barrier.idle),
    Layer.succeed(Statement.CurrentTransformer, probe.transformer),
    barrier.layer,
  );
});

const services = Layer.mergeAll(
  Typing.layer,
  Streams.layer,
  Presence.layer,
).pipe(
  Layer.provideMerge(Connections.layer),
  Layer.provideMerge(Metrics.layer),
  Layer.provideMerge(
    servicesLayer(
      testConfig({
        wsStreamExpiryMs: STREAM_EXPIRY_MS,
        wsHeartbeatMs: OFFLINE_GRACE_MS,
      }),
    ).pipe(Layer.orDie),
  ),
  Layer.provideMerge(
    GatewayConfig.layer(
      testConfig({
        wsStreamExpiryMs: STREAM_EXPIRY_MS,
        wsHeartbeatMs: OFFLINE_GRACE_MS,
      }),
    ),
  ),
  Layer.provideMerge(timerBarrier),
);

// Alice is the one acting; Bob is in the channel and watches.
const channelOfAliceAndBob = Effect.gen(function* () {
  const connections = yield* Connections;
  const alice = yield* makeTestConnection("alice");
  const bob = yield* makeTestConnection("bob");
  const sql = yield* PgClient.PgClient;
  yield* sql`INSERT INTO channels(id,application_id,type) VALUES (${CHANNEL}, 'default', 'timer') ON CONFLICT DO NOTHING`.pipe(
    Effect.orDie,
  );
  for (const userId of ["alice", "bob"])
    yield* sql`INSERT INTO channel_participants(application_id,channel_id,user_id,role) VALUES ('default',${CHANNEL},${userId},'member') ON CONFLICT (channel_id,user_id) DO UPDATE SET left_at = NULL`.pipe(
      Effect.orDie,
    );
  yield* connections.add(alice, [CHANNEL]);
  yield* connections.add(bob, [CHANNEL]);
  return { connections, alice, bob };
});

// Negative assertions use a complete drain at the current TestClock time:
// no runnable timer/delivery work or SQL continuation remains to send a frame.
const idle = Effect.flatMap(TimerIdle, (wait) => wait);

describe("typing", () => {
  it.effect(
    "is announced to the others, and stopped after five quiet seconds",
    () =>
      Effect.gen(function* () {
        const typing = yield* Typing;
        const { alice, bob } = yield* channelOfAliceAndBob;

        yield* typing.update(ALICE, CHANNEL, true);
        assert.deepStrictEqual(framesOfType(bob, "typing.update"), [
          {
            type: "typing.update",
            channel_id: CHANNEL,
            user_id: "alice",
            is_typing: true,
          },
        ]);
        assert.lengthOf(framesOfType(alice, "typing.update"), 0);

        yield* TestClock.adjust(TYPING_EXPIRY_MS - 1);
        yield* idle;
        assert.lengthOf(framesOfType(bob, "typing.update"), 1);

        yield* TestClock.adjust(1);
        yield* nextFrameOfType(
          bob,
          "typing.update",
          (frame) => !frame.is_typing,
        );
        assert.deepStrictEqual(
          framesOfType(bob, "typing.update").map((frame) => frame.is_typing),
          [true, false],
        );
      }).pipe(Effect.provide(services)),
  );

  it.effect("waits five seconds from the latest typing.start", () =>
    Effect.gen(function* () {
      const typing = yield* Typing;
      const { bob } = yield* channelOfAliceAndBob;

      yield* typing.update(ALICE, CHANNEL, true);
      yield* TestClock.adjust(TYPING_EXPIRY_MS - 1);
      yield* typing.update(ALICE, CHANNEL, true);
      yield* TestClock.adjust(TYPING_EXPIRY_MS - 1);
      yield* idle;
      assert.lengthOf(framesOfType(bob, "typing.update"), 2);

      yield* TestClock.adjust(1);
      yield* nextFrameOfType(bob, "typing.update", (frame) => !frame.is_typing);
      assert.lengthOf(framesOfType(bob, "typing.update"), 3);
    }).pipe(Effect.provide(services)),
  );

  it.effect(
    "sends no second stop after typing.stop or when the user's connection closes",
    () =>
      Effect.gen(function* () {
        const typing = yield* Typing;
        const { connections, alice, bob } = yield* channelOfAliceAndBob;

        yield* typing.update(ALICE, CHANNEL, true);
        yield* typing.update(ALICE, CHANNEL, false);
        yield* typing.update(ALICE, CHANNEL, true);
        yield* connections.remove(alice);
        yield* typing.disconnected(ALICE);
        yield* TestClock.adjust(TYPING_EXPIRY_MS * 2);
        yield* idle;

        assert.deepStrictEqual(
          framesOfType(bob, "typing.update").map((frame) => frame.is_typing),
          [true, false, true],
        );
      }).pipe(Effect.provide(services)),
  );

  it.effect(
    "still announces the stop when another connection of the user stays open",
    () =>
      Effect.gen(function* () {
        const typing = yield* Typing;
        const { connections, alice, bob } = yield* channelOfAliceAndBob;
        const aliceElsewhere = yield* makeTestConnection("alice");
        yield* connections.add(aliceElsewhere, [CHANNEL]);

        yield* typing.update(ALICE, CHANNEL, true);
        yield* connections.remove(alice);
        yield* typing.disconnected(ALICE);
        yield* TestClock.adjust(TYPING_EXPIRY_MS);
        yield* nextFrameOfType(
          bob,
          "typing.update",
          (frame) => !frame.is_typing,
        );

        assert.deepStrictEqual(
          framesOfType(bob, "typing.update").map((frame) => frame.is_typing),
          [true, false],
        );
      }).pipe(Effect.provide(services)),
  );
});

describe("streams", () => {
  it.effect(
    "are cancelled for the others once they stay silent for the expiry",
    () =>
      Effect.gen(function* () {
        const streams = yield* Streams;
        const { alice, bob } = yield* channelOfAliceAndBob;

        yield* streams.keepAlive(ALICE, CHANNEL, STREAM);
        yield* TestClock.adjust(STREAM_EXPIRY_MS - 1);
        // Activity pushes the expiry out.
        yield* streams.keepAlive(ALICE, CHANNEL, STREAM);
        yield* TestClock.adjust(STREAM_EXPIRY_MS - 1);
        yield* idle;
        assert.lengthOf(framesOfType(bob, "stream.ended"), 0);

        yield* TestClock.adjust(1);
        yield* nextFrameOfType(bob, "stream.ended");
        yield* idle;
        assert.deepStrictEqual(framesOfType(bob, "stream.ended"), [
          {
            type: "stream.ended",
            channel_id: CHANNEL,
            stream_id: STREAM,
            status: "cancelled",
            sender_id: "alice",
          },
        ]);
        assert.lengthOf(framesOfType(alice, "stream.ended"), 0);

        yield* TestClock.adjust(STREAM_EXPIRY_MS * 2);
        yield* idle;
        assert.lengthOf(framesOfType(bob, "stream.ended"), 1);
      }).pipe(Effect.provide(services)),
  );

  it.effect("end with the given status, and then never expire", () =>
    Effect.gen(function* () {
      const streams = yield* Streams;
      const { bob } = yield* channelOfAliceAndBob;

      yield* streams.keepAlive(ALICE, CHANNEL, STREAM);
      yield* streams.finish(ALICE, CHANNEL, STREAM, "failed");
      yield* TestClock.adjust(STREAM_EXPIRY_MS * 2);
      yield* idle;

      assert.deepStrictEqual(
        framesOfType(bob, "stream.ended").map((frame) => frame.status),
        ["failed"],
      );
    }).pipe(Effect.provide(services)),
  );

  it.effect(
    "are cancelled when the user's last connection closes, not before",
    () =>
      Effect.gen(function* () {
        const streams = yield* Streams;
        const { connections, alice, bob } = yield* channelOfAliceAndBob;
        const aliceElsewhere = yield* makeTestConnection("alice");
        yield* connections.add(aliceElsewhere, [CHANNEL]);
        const otherStream = "0b7f8d52-27f3-4d4b-a1b6-4f6a3a0c3f12";
        yield* streams.keepAlive(ALICE, CHANNEL, STREAM);
        yield* streams.keepAlive(ALICE, CHANNEL, otherStream);

        yield* connections.remove(alice);
        yield* streams.disconnected(ALICE);
        yield* idle;
        assert.lengthOf(framesOfType(bob, "stream.ended"), 0);

        yield* connections.remove(aliceElsewhere);
        yield* streams.disconnected(ALICE);
        yield* idle;
        assert.deepStrictEqual(
          framesOfType(bob, "stream.ended")
            .map((frame) => [frame.stream_id, frame.status])
            .sort(),
          [
            [otherStream, "cancelled"],
            [STREAM, "cancelled"],
          ].sort(),
        );

        yield* TestClock.adjust(STREAM_EXPIRY_MS * 2);
        yield* idle;
        assert.lengthOf(framesOfType(bob, "stream.ended"), 2);
      }).pipe(Effect.provide(services)),
  );
});

const presenceOf = (connection: TestConnection) =>
  framesOfType(connection, "presence.update");

describe("presence", () => {
  it.effect("announces online at once and offline after the grace", () =>
    Effect.gen(function* () {
      const presence = yield* Presence;
      const { connections, alice, bob } = yield* channelOfAliceAndBob;

      yield* presence.connected(ALICE, new Set([CHANNEL]));
      assert.deepStrictEqual(presenceOf(bob), [
        { type: "presence.update", user_id: "alice", status: "online" },
      ]);

      yield* connections.remove(alice);
      yield* presence.disconnected(ALICE);
      yield* TestClock.adjust(OFFLINE_GRACE_MS - 1);
      yield* idle;
      assert.lengthOf(presenceOf(bob), 1);

      yield* TestClock.adjust(1);
      yield* nextFrameOfType(
        bob,
        "presence.update",
        (frame) => frame.status === "offline",
      );
      assert.deepStrictEqual(
        presenceOf(bob).map((frame) => frame.status),
        ["online", "offline"],
      );
    }).pipe(Effect.provide(services)),
  );

  it.effect("never shows a user offline who reconnects within the grace", () =>
    Effect.gen(function* () {
      const presence = yield* Presence;
      const { connections, alice, bob } = yield* channelOfAliceAndBob;
      yield* presence.connected(ALICE, new Set([CHANNEL]));

      yield* connections.remove(alice);
      yield* presence.disconnected(ALICE);
      yield* TestClock.adjust(OFFLINE_GRACE_MS - 1);
      const back = yield* makeTestConnection("alice");
      yield* connections.add(back, [CHANNEL]);
      yield* presence.connected(ALICE, new Set([CHANNEL]));
      yield* TestClock.adjust(OFFLINE_GRACE_MS * 2);
      yield* idle;

      assert.deepStrictEqual(
        presenceOf(bob).map((frame) => frame.status),
        ["online", "online"],
      );
    }).pipe(Effect.provide(services)),
  );

  it.effect("starts no grace while the user has another connection", () =>
    Effect.gen(function* () {
      const presence = yield* Presence;
      const { connections, alice, bob } = yield* channelOfAliceAndBob;
      const aliceElsewhere = yield* makeTestConnection("alice");
      yield* connections.add(aliceElsewhere, [CHANNEL]);
      yield* presence.connected(ALICE, new Set([CHANNEL]));

      yield* connections.remove(alice);
      yield* presence.disconnected(ALICE);
      yield* TestClock.adjust(OFFLINE_GRACE_MS * 2);
      yield* idle;

      assert.deepStrictEqual(
        presenceOf(bob).map((frame) => frame.status),
        ["online"],
      );
    }).pipe(Effect.provide(services)),
  );
});
