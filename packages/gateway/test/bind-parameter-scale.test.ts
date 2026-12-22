import { randomUUID } from "node:crypto";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { ChannelRepository } from "../src/db/channels";
import { IdentityRepository } from "../src/db/identities";
import { SessionRepository } from "../src/db/sessions";
import {
  CHANNEL_READ,
  deliveryFixture,
  READER_READ,
  SESSION_READ,
} from "./helpers/delivery-fixture";

const COUNT = 40_000;

it.effect(
  "validates 40,000 distinct sessions in one statement",
  () => {
    const fixture = deliveryFixture(COUNT);
    fixture.principals[2] = { ...fixture.principals[2]!, expiresAt: 1000 };
    return Effect.gen(function* () {
      yield* fixture.revokeSession(0);
      yield* fixture.disableUser(1);
      const valid = fixture.principals[3]!;
      const principals = [
        ...fixture.principals,
        valid,
        { ...valid },
        { ...valid, userId: "wrong-user" },
        { ...valid, applicationId: "wrong-app" },
        { ...valid, expiresAt: valid.expiresAt + 1000 },
        { ...valid, sessionId: randomUUID() },
      ];
      const sessions = yield* SessionRepository;
      const active = yield* sessions.activePrincipals(principals, 1000);
      assert.deepStrictEqual(
        active,
        new Set([...fixture.principals.slice(3), principals[COUNT + 1]!]),
      );
      assert.deepStrictEqual(fixture.statements, [SESSION_READ]);
      assert.lengthOf(fixture.compiledFor(SESSION_READ)![1], 2);
      fixture.clearStatements();
      assert.strictEqual((yield* sessions.activePrincipals([], 1000)).size, 0);
      assert.deepStrictEqual(fixture.statements, []);
    }).pipe(Effect.provide(fixture.authorization));
  },
  30_000,
);

it.effect(
  "checks 40,000 users' delivery and readable memberships",
  () => {
    const fixture = deliveryFixture(COUNT);
    return Effect.gen(function* () {
      yield* fixture.removeMember(0);
      yield* fixture.disableUser(1);
      const channel = fixture.channels[0]!.id;
      const users = fixture.principals.map((p) => p.userId);
      const rows = yield* (yield* ChannelRepository).deliveryResources(
        [channel],
        [fixture.app.id, ...users],
        users,
      );
      assert.lengthOf(rows, 1);
      assert.deepStrictEqual(
        new Set([...rows[0]!.admin_ids, ...rows[0]!.member_ids]),
        new Set(users.slice(1)),
      );
      const readable = yield* (yield* IdentityRepository).readableMemberUserIds(
        fixture.app.id,
        channel,
      );
      assert.deepStrictEqual(new Set(readable), new Set(users.slice(2)));
      assert.deepStrictEqual(fixture.statements, [CHANNEL_READ, READER_READ]);
      assert.lengthOf(fixture.compiledFor(CHANNEL_READ)![1], 4);
      assert.lengthOf(fixture.compiledFor(READER_READ)![1], 2);
    }).pipe(Effect.provide(fixture.authorization));
  },
  30_000,
);

it.effect(
  "reads and rechecks memberships across 40,000 channels",
  () => {
    const fixture = deliveryFixture(1, COUNT);
    return Effect.gen(function* () {
      const channels = yield* ChannelRepository;
      const ids = fixture.channels.map((c) => c.id);
      const found = yield* channels.getMany(ids);
      assert.deepStrictEqual(new Set(found.map((c) => c.id)), new Set(ids));
      for (const channel of found)
        assert.deepStrictEqual(
          channel.participants.map((p) => p.user_id),
          ["user-0"],
        );
      const resources = yield* channels.deliveryResources(
        ids,
        [fixture.app.id],
        ["user-0"],
      );
      assert.deepStrictEqual(new Set(resources.map((c) => c.id)), new Set(ids));
      for (const resource of resources)
        assert.deepStrictEqual(resource.admin_ids, ["user-0"]);
      assert.deepStrictEqual(fixture.statements, [
        "ChannelRepository.getMany",
        "ChannelRepository.getMany",
        CHANNEL_READ,
      ]);
      assert.lengthOf(fixture.compiledFor("ChannelRepository.getMany")![1], 1);
      assert.lengthOf(fixture.compiledFor(CHANNEL_READ)![1], 4);
    }).pipe(Effect.provide(fixture.authorization));
  },
  30_000,
);
