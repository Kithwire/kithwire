import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { GatewayConfig } from "../src/config";
import { Connections } from "../src/ws/connections";
import { Streams } from "../src/ws/streams";
import { captureLogs } from "./helpers/effect-logs";
import { CHANNEL_READ, deliveryFixture } from "./helpers/delivery-fixture";
import { testConfig } from "./helpers/gateway";

it.effect(
  "a fenced terminal stream frame preserves sender and viewer sockets; local receiver expiry owns lost-ending cleanup",
  () => {
    const fixture = deliveryFixture(2);
    const channel = fixture.channels[0]!.id;
    const logs = captureLogs();
    const layer = Streams.layer.pipe(
      Layer.provideMerge(fixture.layer),
      Layer.provide(
        GatewayConfig.layer(testConfig({ wsStreamExpiryMs: 4000 })),
      ),
    );
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const streams = yield* Streams;
      const sender = fixture.makeConnection(0);
      const viewer = fixture.makeConnection(1);
      yield* connections.add(sender.connection, [channel]);
      yield* connections.add(viewer.connection, [channel]);
      yield* connections.broadcastToChannelExcept(
        channel,
        sender.connection.userId,
        {
          type: "stream.updated",
          channel_id: channel,
          stream_id: "s",
          kind: "text",
          text: "partial result",
          sender_id: sender.connection.userId,
        },
      );
      yield* streams.keepAlive(sender.connection.principal, channel, "s");
      fixture.before(CHANNEL_READ, () =>
        connections
          .invalidateAuthorization(fixture.app.id, channel)
          .pipe(Effect.asVoid),
      );
      yield* streams.finish(
        sender.connection.principal,
        channel,
        "s",
        "cancelled",
      );
      fixture.before(CHANNEL_READ, undefined);
      // finish removes its server idle timer, so no later terminal retry occurs.
      // SDK stream-idle expiry separately bounds the viewer placeholder to 60s.
      yield* TestClock.adjust(60000);
      yield* fixture.idle;
      assert.deepStrictEqual(
        viewer.frames.map((frame) => frame.type),
        ["stream.updated"],
      );
      assert.lengthOf(sender.closes, 0);
      assert.lengthOf(viewer.closes, 0);
      assert.strictEqual(yield* connections.totalConnections, 2);
      assert.isTrue(
        logs.entries.some(
          (entry) =>
            entry.message ===
            "Socket frame undelivered after authorization retries; transient frame dropped",
        ),
      );
    }).pipe(Effect.provide(layer), Effect.provide(logs.layer));
  },
);
