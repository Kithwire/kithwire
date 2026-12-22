import { assert, it } from "@effect/vitest";
import { Effect, Layer, PubSub } from "effect";
import { TestClock } from "effect/testing";
import { PgListener } from "../src/db/pg-listener";
import { capabilityRefreshLayer } from "../src/ws/capability-refresh";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { makeStubListener } from "./helpers/stub-listener";

it.effect(
  "an unreadable channel waits for listener reconnect before refreshing capabilities",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const { notifications, reconnects, listener } = yield* makeStubListener;
      const connections = yield* Connections;
      const channelId = fixture.channels[0]!.id;
      const recipient = fixture.makeConnection(1);
      yield* connections.add(recipient.connection, [channelId]);
      yield* Layer.build(capabilityRefreshLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      let reads = 0;
      fixture.before("ChannelRepository.authorization", () =>
        Effect.suspend(() => {
          reads++;
          return Effect.die(new Error("database unavailable"));
        }),
      );
      yield* PubSub.publish(notifications, {
        processId: 1,
        channel: "kithwire_control",
        payload: JSON.stringify({ app: fixture.app.id, channel_id: channelId }),
      });
      yield* fixture.idle;
      for (let i = 0; i < 50; i++) {
        yield* TestClock.adjust("100 millis");
        yield* fixture.idle;
      }
      assert.strictEqual(reads, 1);
      assert.deepStrictEqual(recipient.frames, []);
      fixture.before("ChannelRepository.authorization", undefined);
      yield* PubSub.publish(reconnects, undefined);
      yield* fixture.idle;
      assert.lengthOf(
        recipient.frames.filter(
          (frame) => frame.type === "channel.capabilities",
        ),
        1,
      );
    }).pipe(Effect.provide(fixture.layer));
  },
);
