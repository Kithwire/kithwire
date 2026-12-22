import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { Access, deliveryDecision } from "../src/auth/access";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";

for (const removed of [false, true])
  it.effect(
    `delivery reads fresh membership through repeated invalidations, removed=${removed}`,
    () => {
      const fixture = deliveryFixture(1, 1, { snapshots: "on" });
      return Effect.gen(function* () {
        const access = yield* Access;
        const connections = yield* Connections;
        const channelId = fixture.channels[0]!.id;
        const principal = fixture.principals[0]!;
        yield* connections.add(fixture.makeConnection(0).connection, [
          channelId,
        ]);
        fixture.before("ChannelRepository.authorization", (n) =>
          Effect.gen(function* () {
            if (removed && n === 1) yield* fixture.removeMember(0);
            yield* connections.invalidateAuthorization(
              fixture.app.id,
              channelId,
            );
          }),
        );
        const authority = yield* access.delivery([principal], [channelId]);
        assert.strictEqual(
          deliveryDecision(authority, principal, channelId, 0),
          removed ? "denied" : "deliver",
        );
        // Fresh retry authority is still fenced against a subsequent notification.
        yield* connections.invalidateAuthorization(fixture.app.id, channelId);
        assert.strictEqual(
          deliveryDecision(authority, principal, channelId, 0),
          "unavailable",
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
