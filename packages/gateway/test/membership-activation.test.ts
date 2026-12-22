import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import type pg from "pg";
import { DEFAULT_FANOUT_RETRY } from "../src/fanout/fanout-retry";
import { watchMembershipCatchup } from "../src/fanout/membership-catchup";
import { makeNotificationHandlers } from "../src/fanout/notifier";
import { Connections } from "../src/ws/connections";
import { createFixturePool } from "./helpers/database";
import {
  activationOf,
  fixtureSql,
  membershipFixture as fixtureFor,
  membershipNotifications,
  setUpSocket,
} from "./helpers/membership-fixture";

// Migration 021's rules for a membership's identity: the
// (channel, user, application) key never changes, an activation number is
// never reused, and joined_at changes only when a membership starts.

const stored = (channel: string) =>
  fixtureSql(
    "SELECT activation, joined_at, left_at FROM channel_participants WHERE channel_id = $1 AND user_id = 'user-2'",
    [channel],
  ).pipe(Effect.map((result) => result.rows[0]));

// The error PostgreSQL answers a statement with; the statement must fail.
const refusal = (text: string, values: ReadonlyArray<unknown>) =>
  Effect.acquireUseRelease(
    Effect.sync(createFixturePool),
    (pool) =>
      Effect.tryPromise({
        try: () => pool.query(text, [...values]),
        catch: (error) => error as pg.DatabaseError,
      }).pipe(Effect.flip),
    (pool) => Effect.promise(() => pool.end()),
  );

// Somewhere the participant could otherwise move to: a user of the
// Application with no membership, another channel of it, or the default
// Application every database has.
const TARGETS = {
  user_id: {
    create:
      "INSERT INTO users (application_id, id) SELECT application_id, 'moved-user' FROM channels WHERE id = $1",
    set: "user_id = 'moved-user'",
  },
  channel_id: {
    create:
      "INSERT INTO channels (id, application_id, type) SELECT '00000000-0000-4000-8000-0000000000aa', application_id, 'moved' FROM channels WHERE id = $1",
    set: "channel_id = '00000000-0000-4000-8000-0000000000aa'",
  },
  application_id: {
    create: undefined,
    set: "application_id = 'default'",
  },
} as const;

it.effect.each(["user_id", "channel_id", "application_id"] as const)(
  "refuses an update that changes a participant's %s with stamp_membership_change's check violation",
  (column) => {
    const f = fixtureFor();
    const target = TARGETS[column];
    return Effect.gen(function* () {
      if (target.create) yield* fixtureSql(target.create, [f.channel]);
      const error = yield* refusal(
        `UPDATE channel_participants SET ${target.set} WHERE channel_id = $1 AND user_id = 'user-2'`,
        [f.channel],
      );
      assert.equal(error.code, "23514");
      assert.include(error.where ?? "", "stamp_membership_change");
      assert.isDefined(yield* stored(f.channel));
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "keeps joined_at through a departure and through updates of a departed member",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const before = yield* stored(f.channel);
      yield* fixtureSql(
        "UPDATE channel_participants SET left_at = now(), joined_at = now() + interval '1 hour' WHERE channel_id = $1 AND user_id = 'user-2'",
        [f.channel],
      );
      yield* fixtureSql(
        "UPDATE channel_participants SET role = 'departed', joined_at = now() + interval '2 hours' WHERE channel_id = $1 AND user_id = 'user-2'",
        [f.channel],
      );
      const after = yield* stored(f.channel);
      assert.isNotNull(after.left_at);
      assert.deepEqual(
        { activation: after.activation, joined_at: after.joined_at },
        { activation: before.activation, joined_at: before.joined_at },
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "catches up and later removes a connected member rejoined after TRUNCATE ... RESTART IDENTITY, from the notifications PostgreSQL emits",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      yield* watchMembershipCatchup;
      // Well past the numbers a restarted sequence would hand out next.
      yield* fixtureSql(
        "SELECT setval('channel_participants_activation_seq', 512)",
      );
      yield* fixtureSql(
        "UPDATE channel_participants SET left_at = now() WHERE channel_id = $1 AND user_id = 'user-2'",
        [f.channel],
      );
      yield* fixtureSql(
        "UPDATE channel_participants SET left_at = NULL, joined_at = now() WHERE channel_id = $1 AND user_id = 'user-2'",
        [f.channel],
      );
      const socket = yield* setUpSocket(f, "connected");
      const before = yield* activationOf(f.channel);
      assert.isAbove(before, 512);
      const notifications = yield* membershipNotifications(f.channel);
      yield* fixtureSql("TRUNCATE channel_participants RESTART IDENTITY");
      yield* fixtureSql(
        "INSERT INTO channel_participants (application_id, channel_id, user_id, role) SELECT application_id, id, 'user-2', 'member' FROM channels WHERE id = $1",
        [f.channel],
      );
      const after = yield* activationOf(f.channel);
      assert.isAbove(after, before);
      yield* fixtureSql(
        "INSERT INTO messages (channel_id, sender_id, content, client_msg_id) VALUES ($1, 'user-0', 'sent after the rejoin', gen_random_uuid())",
        [f.channel],
      );

      const joined = yield* notifications.next;
      assert.deepInclude(JSON.parse(joined.payload), {
        action: "joined",
        activation: after,
      });
      yield* handlers.membership(handlers.routeMembership(joined));
      assert.deepEqual(
        socket.frames.flatMap((frame) =>
          frame.type === "message.new" ? [frame.content] : [],
        ),
        ["sent after the rejoin"],
      );
      assert.deepEqual(
        [...(yield* connections.channelsOf(socket.connection))],
        [f.channel],
      );

      yield* fixtureSql(
        "UPDATE channel_participants SET left_at = now() WHERE channel_id = $1 AND user_id = 'user-2'",
        [f.channel],
      );
      const left = yield* notifications.next;
      assert.deepInclude(JSON.parse(left.payload), {
        action: "left",
        activation: after,
      });
      yield* handlers.membership(handlers.routeMembership(left));
      assert.deepEqual(
        [...(yield* connections.channelsOf(socket.connection))],
        [],
      );
      assert.isFalse(connections.hasChannel(f.channel));
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);
