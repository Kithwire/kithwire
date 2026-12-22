import { PgClient } from "@effect/sql-pg";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { AttachmentRepository } from "../src/db/attachments";
import { MessageRepository } from "../src/db/messages";
import { watchMembershipCatchup } from "../src/fanout/membership-catchup";
import { ObjectStorage } from "../src/s3/object-storage";
import { UserProfiles } from "../src/user-profile/user-profiles";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { captureLogs } from "./helpers/effect-logs";
import { unprobed } from "./helpers/statement-probe";

const joinedAt = "2026-10-08T00:00:00.000Z";
const fixtureFor = () => {
  const fixture = deliveryFixture(2);
  const layer = Layer.mergeAll(
    AttachmentRepository.layer,
    ObjectStorage.layer,
    UserProfiles.layer,
  ).pipe(Layer.provideMerge(fixture.layer));
  const channel = fixture.channels[0]!.id;
  const joiner = fixture.makeConnection(0);
  const peer = fixture.makeConnection(1);
  const register = Effect.gen(function* () {
    const connections = yield* Connections;
    yield* watchMembershipCatchup;
    yield* connections.add(joiner.connection, []);
    yield* connections.add(peer.connection, [channel]);
    fixture.clearStatements();
    return connections;
  });
  return { ...fixture, fixture, layer, channel, joiner, peer, register };
};

it.effect(
  "a quiet join performs one bounded read, with no profiles or attachment reads",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* f.register;
      yield* connections.addChannelMember(
        f.channel,
        f.joiner.connection.principal,
        { activation: 1, joinedAt },
      );
      assert.deepEqual(f.fixture.statements, ["MessageRepository.sinceJoin"]);
      assert.deepEqual(f.joiner.frames, []);
      assert.deepEqual(f.joiner.closes, []);
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect("setup membership loads and rechecks do not run catch-up", () => {
  const f = fixtureFor();
  return Effect.gen(function* () {
    const connections = yield* f.register;
    yield* connections.addChannelMember(
      f.channel,
      f.joiner.connection.principal,
    );
    assert.deepEqual(f.fixture.statements, []);
    assert.deepEqual(f.joiner.frames, []);
    assert.deepEqual(f.joiner.closes, []);
  }).pipe(Effect.provide(f.layer), Effect.scoped);
});

it.effect(
  "replays only the inclusive overlap window, ordered by id and only to joiners",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      // Insertion/ID order deliberately differs from timestamp order.
      yield* unprobed(sql`INSERT INTO messages(channel_id,sender_id,content,client_msg_id,created_at)
      SELECT ${f.channel}, 'user-1', offset_ms::text, gen_random_uuid(),
        ${joinedAt}::timestamptz + offset_ms * interval '1 millisecond'
      FROM unnest(ARRAY[-2001, 100, -2000, -1000]) AS offset_ms`);
      const connections = yield* f.register;
      yield* connections.addChannelMember(
        f.channel,
        f.joiner.connection.principal,
        { activation: 1, joinedAt },
      );
      const messages = f.joiner.frames.filter(
        (frame) => frame.type === "message.new",
      );
      assert.deepEqual(
        messages.map((frame) => frame.content),
        ["100", "-2000", "-1000"],
      );
      assert.deepEqual(f.peer.frames, []);
      assert.deepEqual(f.joiner.closes, []);
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "a catch-up read failure logs and closes only the newly joined sockets",
  () => {
    const f = fixtureFor();
    const logs = captureLogs();
    return Effect.gen(function* () {
      const connections = yield* f.register;
      yield* f.withoutTable(
        "messages",
        connections.addChannelMember(f.channel, f.joiner.connection.principal, {
          activation: 1,
          joinedAt,
        }),
      );
      assert.deepEqual(f.joiner.closes, [1011]);
      assert.deepEqual(f.joiner.closeReasons, [`sync:${f.channel}`]);
      assert.deepEqual(f.peer.closes, []);
      assert.isTrue(
        logs.entries.some((entry) =>
          entry.message.includes("Membership message catch-up failed"),
        ),
      );
    }).pipe(Effect.provide(f.layer), Effect.provide(logs.layer), Effect.scoped);
  },
);

it.effect(
  "the join-window query uses the time index to skip a large old history",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      yield* unprobed(sql`INSERT INTO messages(channel_id,sender_id,content,client_msg_id,created_at)
      SELECT ${f.channel}, 'user-1', 'old', gen_random_uuid(), '2000-01-01'::timestamptz
      FROM generate_series(1, 5000)`);
      yield* unprobed(sql`ANALYZE messages`);
      const messages = yield* MessageRepository;
      const batch = yield* messages.sinceJoin(f.channel, joinedAt);
      assert.deepEqual(batch, { messages: [], hasMore: false });
      const [query, parameters] = f.compiledFor("MessageRepository.sinceJoin")!;
      const plan = yield* unprobed(
        sql.unsafe(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`,
          parameters,
        ),
      );
      const evidence = JSON.stringify(plan);
      assert.include(evidence, "idx_messages_channel_created_at");
      assert.include(evidence, "Index Cond");
      assert.include(evidence, "created_at >=");
      assert.notMatch(
        evidence,
        /"Node Type":"Seq Scan"[^}]*"Relation Name":"messages"/,
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);
