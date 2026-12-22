import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { AuthorizationSnapshots } from "../src/auth/authorization-snapshots";
import { deliveryFixture } from "./helpers/delivery-fixture";

it.effect(
  "channel snapshots evict by total members before reaching the channel cap",
  () => {
    const fixture = deliveryFixture(2, 3, {
      snapshots: "on",
      snapshotMembers: 4,
    });
    return Effect.gen(function* () {
      const snapshots = yield* AuthorizationSnapshots;
      for (const n of [0, 1, 0, 2])
        yield* snapshots.channel(fixture.channels[n]!.id);
      fixture.clearStatements();
      yield* snapshots.channel(fixture.channels[0]!.id);
      yield* snapshots.channel(fixture.channels[2]!.id);
      assert.deepStrictEqual(fixture.statements, []);
      yield* snapshots.channel(fixture.channels[1]!.id);
      assert.deepStrictEqual(fixture.statements, [
        "ChannelRepository.authorization",
      ]);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "a channel larger than the configured member budget is never retained",
  () => {
    const fixture = deliveryFixture(2, 1, {
      snapshots: "on",
      snapshotMembers: 1,
    });
    return Effect.gen(function* () {
      const snapshots = yield* AuthorizationSnapshots;
      yield* snapshots.channel(fixture.channels[0]!.id);
      fixture.clearStatements();
      yield* snapshots.channel(fixture.channels[0]!.id);
      assert.deepStrictEqual(fixture.statements, [
        "ChannelRepository.authorization",
      ]);
    }).pipe(Effect.provide(fixture.layer));
  },
);
