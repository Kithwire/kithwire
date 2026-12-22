import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { AttachmentRepository } from "../src/db/attachments";
import { watchMembershipCatchup } from "../src/fanout/membership-catchup";
import { makeMembershipFanout } from "../src/fanout/membership-fanout";
import { MembershipOrder } from "../src/fanout/membership-order";
import { makeMembershipRecovery } from "../src/fanout/membership-recovery";
import { ObjectStorage } from "../src/s3/object-storage";
import { UserProfiles } from "../src/user-profile/user-profiles";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";

// Three members of one channel in Postgres: user-0 is registered in it,
// user-1 is registered but removed (the departure was missed), user-2 is
// connected without it (the join was missed).
const fixtureFor = () => {
  const fixture = deliveryFixture(3);
  const layer = Layer.mergeAll(
    AttachmentRepository.layer,
    ObjectStorage.layer,
    UserProfiles.layer,
  ).pipe(Layer.provideMerge(fixture.layer));
  const channel = fixture.channels[0]!.id;
  const [peer, removed, joiner] = [0, 1, 2].map(fixture.makeConnection);
  const missed = [
    ...[1, 2].map((index) => ({
      applicationId: fixture.app.id,
      channelId: channel,
      userId: `user-${index}`,
    })),
    // Nobody connected, in a channel nobody here is in.
    {
      applicationId: fixture.app.id,
      channelId: crypto.randomUUID(),
      userId: "outsider",
    },
  ];
  const setUp = Effect.gen(function* () {
    const connections = yield* Connections;
    yield* watchMembershipCatchup;
    yield* connections.add(peer!.connection, [channel]);
    yield* connections.add(removed!.connection, [channel]);
    yield* connections.add(joiner!.connection, []);
    yield* fixture.removeMember(1);
    const membership = yield* makeMembershipFanout;
    const recovery = yield* makeMembershipRecovery(new MembershipOrder());
    fixture.clearStatements();
    const recover = recovery.recover(
      missed,
      membership.apply,
      () => Effect.void,
    );
    return { connections, recover };
  });
  return { fixture, layer, channel, peer, removed, joiner, setUp };
};

const types = (frames: ReadonlyArray<{ type: string }>) =>
  frames.map((frame) =>
    "user_id" in frame ? `${frame.type}:${frame.user_id}` : frame.type,
  );

it.effect(
  "reconciles a missed join and departure with one read of the local memberships, then the live path's own reads",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const { connections, recover } = yield* f.setUp;
      // The outsider is held nowhere here: never read.
      assert.strictEqual(yield* recover, 2);
      assert.deepEqual(f.fixture.statements[0], "ParticipantRepository.stored");
      // Then what live notifications cost: the join's participant read and
      // catch-up window, and each announcement's delivery authorization
      // (snapshots off here: a channel and a session read per broadcast).
      assert.deepEqual([...f.fixture.statements].sort(), [
        "ChannelRepository.deliveryResources",
        "ChannelRepository.deliveryResources",
        "MessageRepository.sinceJoin",
        "ParticipantRepository.findActive",
        "ParticipantRepository.stored",
        "SessionRepository.activePrincipals",
        "SessionRepository.activePrincipals",
      ]);
      assert.deepEqual(
        [...(yield* connections.channelsOf(f.joiner!.connection))],
        [f.channel],
      );
      assert.deepEqual(
        [...(yield* connections.channelsOf(f.removed!.connection))],
        [],
      );
      assert.deepEqual(types(f.joiner!.frames), ["participant.joined:user-2"]);
      assert.deepEqual(types(f.peer!.frames).sort(), [
        "participant.joined:user-2",
        "participant.left:user-1",
      ]);
      assert.deepEqual(f.removed!.frames, [
        {
          type: "channel.capabilities",
          channel_id: f.channel,
          capabilities: [],
        },
      ]);
      assert.deepEqual(
        [f.peer, f.removed, f.joiner].flatMap((s) => s!.closes),
        [],
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect("reads nothing when no missed membership is held locally", () => {
  const f = fixtureFor();
  return Effect.gen(function* () {
    const recovery = yield* makeMembershipRecovery(new MembershipOrder());
    const membership = yield* makeMembershipFanout;
    f.fixture.clearStatements();
    const recovered = yield* recovery.recover(
      [{ applicationId: f.fixture.app.id, channelId: f.channel, userId: "x" }],
      membership.apply,
      () => Effect.void,
    );
    assert.strictEqual(recovered, 0);
    assert.deepEqual(f.fixture.statements, []);
  }).pipe(Effect.provide(f.layer), Effect.scoped);
});

it.effect(
  "fails, for the caller's fallback, when the stored memberships cannot be read",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const { connections, recover } = yield* f.setUp;
      const exit = yield* Effect.exit(
        f.fixture.withoutTable("channel_participants", recover),
      );
      assert.strictEqual(exit._tag, "Failure");
      // Nothing was applied from a read that did not happen.
      assert.deepEqual(
        [...(yield* connections.channelsOf(f.removed!.connection))],
        [f.channel],
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);
