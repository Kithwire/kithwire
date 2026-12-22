import { TestClock } from "effect/testing";
import { assert, it } from "@effect/vitest";
import { randomUUID } from "node:crypto";
import { Effect, Layer, PubSub } from "effect";
import { AuthorizationSnapshots } from "../src/auth/authorization-snapshots";
import { PgListener } from "../src/db/pg-listener";
import { capabilityRefreshLayer } from "../src/ws/capability-refresh";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { makeStubListener } from "./helpers/stub-listener";

for (const churn of [false, true])
  it.effect(`capability refresh survives, unrelated churn=${churn}`, () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const { notifications, listener } = yield* makeStubListener;
      const connections = yield* Connections;
      const snapshots = yield* AuthorizationSnapshots;
      const channelId = fixture.channels[0]!.id;
      const member = fixture.makeConnection(1);
      yield* connections.add(member.connection, [channelId]);
      yield* Layer.build(capabilityRefreshLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      if (churn)
        fixture.before("ChannelRepository.authorization", () =>
          Effect.sync(() =>
            snapshots.invalidate("unrelated-app", randomUUID()),
          ),
        );
      // The member's own channel changed: it is now an admin.
      yield* fixture.setAdmin(1, true);
      yield* PubSub.publish(notifications, {
        processId: 1,
        channel: "kithwire_control",
        payload: JSON.stringify({ app: fixture.app.id, channel_id: channelId }),
      });
      yield* fixture.idle;
      const caps = member.frames.filter(
        (f) => f.type === "channel.capabilities",
      );
      assert.strictEqual(caps.length, 1);
    }).pipe(Effect.provide(fixture.layer));
  });

for (const change of [
  "other channel",
  "other policy",
  "flush",
  "same channel",
] as const)
  it.effect(`capability refresh survives ${change} during its read`, () => {
    const fixture = deliveryFixture(2, 2, { snapshots: "on" });
    return Effect.gen(function* () {
      const { notifications, listener } = yield* makeStubListener;
      const connections = yield* Connections;
      const snapshots = yield* AuthorizationSnapshots;
      const channelId = fixture.channels[0]!.id;
      const member = fixture.makeConnection(1);
      yield* connections.add(member.connection, [channelId]);
      yield* Layer.build(capabilityRefreshLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      yield* fixture.setAdmin(1, true);
      fixture.before("ChannelRepository.authorization", (n) => {
        if (n !== 1) return Effect.void;
        if (change === "same channel")
          return connections
            .invalidateAuthorization(fixture.app.id, channelId)
            .pipe(Effect.asVoid);
        return Effect.sync(() => {
          if (change === "flush") snapshots.flush();
          else
            snapshots.invalidate(
              change === "other policy" ? "other-app" : fixture.app.id,
              change === "other policy" ? undefined : fixture.channels[1]!.id,
            );
        });
      });
      yield* PubSub.publish(notifications, {
        processId: 1,
        channel: "kithwire_control",
        payload: JSON.stringify({ app: fixture.app.id, channel_id: channelId }),
      });
      yield* fixture.idle;
      yield* TestClock.adjust("100 millis");
      yield* fixture.idle;
      const caps = member.frames.filter(
        (frame) => frame.type === "channel.capabilities",
      );
      assert.lengthOf(caps, 1);
      assert.include(caps[0]!.capabilities, "member.add");
    }).pipe(Effect.provide(fixture.layer));
  });
