import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { GatewayConfig } from "../src/config";
import { Presence } from "../src/presence/presence";
import { Connections } from "../src/ws/connections";
import {
  CHANNEL_READ,
  deliveryFixture,
  SESSION_READ,
} from "./helpers/delivery-fixture";
import { testConfig } from "./helpers/gateway";

describe("batched presence", () => {
  it.effect.each([20, 2000])(
    "uses two SQL reads and one frame per socket across 100 channels with %i online users",
    (users) => {
      const fixture = deliveryFixture(users, 100);
      const presence = Presence.layer.pipe(
        Layer.provideMerge(fixture.layer),
        Layer.provide(GatewayConfig.layer(testConfig())),
      );
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = Array.from({ length: users }, (_, n) =>
          fixture.makeConnection(n),
        );
        const channelIds = fixture.channels.map((c) => c.id);
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, channelIds);
        fixture.clearStatements();
        yield* (yield* Presence).connected(
          { applicationId: fixture.app.id, userId: "user-0" },
          new Set(channelIds),
        );
        assert.deepStrictEqual(fixture.statements, [
          SESSION_READ,
          CHANNEL_READ,
        ]);
        assert.isTrue(
          recipients.every(
            (recipient) =>
              recipient.frames.length === 1 &&
              recipient.frames[0]!.type === "presence.update",
          ),
        );
        yield* fixture.setPolicy({
          preset: "collaborative",
          deny: { member: ["channel.read"] },
        });
        yield* fixture.revokeSession(0);
        yield* (yield* Presence).connected(
          { applicationId: fixture.app.id, userId: "user-0" },
          new Set(channelIds),
        );
        assert.deepStrictEqual(recipients[0]!.closes, [4001]);
        assert.lengthOf(recipients[1]!.frames, 1);
        assert.lengthOf(recipients[2]!.frames, 2);
      }).pipe(Effect.provide(presence));
    },
    30000,
  );
});
