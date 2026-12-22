import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { makeListenerFeeds } from "../src/db/listener-feeds";
import { ParticipantRepository } from "../src/db/participants";
import { DEFAULT_FANOUT_RETRY } from "../src/fanout/fanout-retry";
import { watchMembershipCatchup } from "../src/fanout/membership-catchup";
import { makeNotificationHandlers } from "../src/fanout/notifier";
import { MEMBERSHIP_TOPIC } from "../src/fanout/notify-topics";
import { Connections } from "../src/ws/connections";
import {
  makeMembershipLoad,
  makeMembershipRecheck,
} from "../src/ws/membership-recheck";
import {
  activationOf,
  fixtureSql,
  membershipFixture as fixtureFor,
  rejoin,
  setUpSocket,
} from "./helpers/membership-fixture";

// a socket's reads of its user's memberships (setup's first read
// and the re-read after registration) and the activation each membership
// carries (migration 021). user-2 starts as an active member of the channel.

it.effect(
  "takes a departure handled between a socket's first read and its registration off that socket",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const load = yield* makeMembershipLoad;
      const recheck = yield* makeMembershipRecheck;
      const socket = f.member!.connection;
      const activation = yield* activationOf(f.channel);
      const { ids, read } = yield* load(socket.principal);
      yield* f.fixture.removeMember(2);
      yield* handlers.membership(
        handlers.routeMembership(f.notification("left", activation)),
      );
      connections.addUnsafe(socket, ids, read);
      yield* recheck(socket);
      assert.deepEqual([...(yield* connections.channelsOf(socket))], []);
      assert.isFalse(connections.hasChannel(f.channel));
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "reads again when a departure is handled while the re-read is outstanding, instead of applying the addition it found",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const participants = yield* ParticipantRepository;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      yield* f.fixture.removeMember(2);
      const socket = (yield* setUpSocket(f, "setup")).connection;
      const rejoined = yield* rejoin(f.channel);
      // The first re-read finds the rejoin; the departure commits and is
      // handled before it returns.
      let departures = 0;
      const getUserMemberships = (userId: string, applicationId: string) =>
        participants
          .getUserMemberships(userId, applicationId)
          .pipe(
            Effect.tap(() =>
              departures++ > 0
                ? Effect.void
                : f.fixture
                    .removeMember(2)
                    .pipe(
                      Effect.andThen(
                        handlers.membership(
                          handlers.routeMembership(
                            f.notification("left", rejoined),
                          ),
                        ),
                      ),
                    ),
            ),
          );
      const recheck = yield* makeMembershipRecheck.pipe(
        Effect.provideService(ParticipantRepository, {
          ...participants,
          getUserMemberships,
        }),
      );
      yield* recheck(socket);
      assert.deepEqual([...(yield* connections.channelsOf(socket))], []);
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "fails setup when the re-read fails, leaving the socket's channels as they were",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const load = yield* makeMembershipLoad;
      const socket = f.member!.connection;
      const { ids, read } = yield* load(socket.principal);
      connections.addUnsafe(socket, ids, read);
      const recheck = yield* makeMembershipRecheck;
      const exit = yield* f.fixture
        .withoutTable("channel_participants", recheck(socket))
        .pipe(Effect.exit);
      assert.isTrue(exit._tag === "Failure");
      assert.deepEqual(
        [...(yield* connections.channelsOf(socket))],
        [f.channel],
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "changes only the registering socket, so an older socket of the user is still caught up from a missed rejoin",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const load = yield* makeMembershipLoad;
      const recheck = yield* makeMembershipRecheck;
      yield* watchMembershipCatchup;
      yield* f.fixture.removeMember(2);
      const older = yield* setUpSocket(f, "older");
      const fresh = { ...f.member!.connection, id: "fresh" };
      const { ids, read } = yield* load(fresh.principal);
      connections.addUnsafe(fresh, ids, read);
      // Rejoined while the fresh socket set up; the notification was missed.
      yield* rejoin(f.channel);
      yield* fixtureSql(
        "INSERT INTO messages(channel_id, sender_id, content, client_msg_id) VALUES ($1, 'user-0', 'sent after the rejoin', gen_random_uuid())",
        [f.channel],
      );
      yield* recheck(fresh);
      assert.deepEqual(
        [...(yield* connections.channelsOf(fresh))],
        [f.channel],
      );
      assert.deepEqual(
        [...(yield* connections.channelsOf(older.connection))],
        [],
      );
      f.fixture.clearStatements();
      yield* handlers.missedMemberships(f.missed);
      assert.lengthOf(
        f.fixture.statements.filter(
          (statement) => statement === "MessageRepository.sinceJoin",
        ),
        1,
      );
      assert.lengthOf(
        older.frames.filter(
          (frame) =>
            frame.type === "message.new" &&
            frame.content === "sent after the rejoin",
        ),
        1,
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "keeps an active member's activation and joined_at through a role update, so recovery does not catch the socket up",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const participants = yield* ParticipantRepository;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      yield* watchMembershipCatchup;
      yield* setUpSocket(f, "stayed");
      const stored = () =>
        fixtureSql(
          "SELECT activation, joined_at FROM channel_participants WHERE channel_id = $1 AND user_id = 'user-2'",
          [f.channel],
        ).pipe(Effect.map((result) => result.rows[0]));
      const before = yield* stored();
      yield* participants.add(
        f.channel,
        { userId: "user-2", role: "new-role" },
        100,
      );
      // Direct SQL cannot move it either.
      yield* fixtureSql(
        "UPDATE channel_participants SET joined_at = now() + interval '1 hour', activation = activation + 100 WHERE channel_id = $1 AND user_id = 'user-2'",
        [f.channel],
      );
      assert.deepEqual(yield* stored(), before);
      f.fixture.clearStatements();
      yield* handlers.missedMemberships(f.missed);
      assert.notInclude(f.fixture.statements, "MessageRepository.sinceJoin");
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect.each([
  ["an earlier joined_at", "joined_at - interval '1 second'"],
  ["the same joined_at", "joined_at"],
] as const)("gives a rejoin with %s a new activation", ([, joinedAt]) => {
  const f = fixtureFor();
  return Effect.gen(function* () {
    const activation = yield* activationOf(f.channel);
    yield* f.fixture.removeMember(2);
    yield* fixtureSql(
      `UPDATE channel_participants SET left_at = NULL, joined_at = ${joinedAt} WHERE channel_id = $1 AND user_id = 'user-2'`,
      [f.channel],
    );
    assert.isAbove(yield* activationOf(f.channel), activation);
  }).pipe(Effect.provide(f.layer), Effect.scoped);
});

it.effect(
  "forgets the channel when the last socket in it closes, though another socket of the user is still open elsewhere",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const older = (yield* setUpSocket(f, "older")).connection;
      const activation = yield* activationOf(f.channel);
      yield* f.fixture.removeMember(2);
      const leave = handlers.routeMembership(
        f.notification("left", activation),
      );
      const rejoined = yield* rejoin(f.channel);
      const join = handlers.routeMembership(f.notification("joined", rejoined));
      const newer = (yield* setUpSocket(f, "newer")).connection;
      yield* handlers.membership(leave);
      assert.deepEqual([...(yield* connections.channelsOf(older))], []);
      assert.deepEqual(
        [...(yield* connections.channelsOf(newer))],
        [f.channel],
      );
      connections.removeUnsafe(newer);
      assert.isFalse(connections.hasChannel(f.channel));
      connections.removeUnsafe(older);
      yield* handlers.membership(join);
      assert.equal(yield* connections.totalConnections, 0);
      assert.isFalse(connections.hasChannel(f.channel));
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "releases a membership whose notification was still queued when its feed closed",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const feeds = yield* makeListenerFeeds(1);
      const activation = yield* activationOf(f.channel);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* feeds.open(
            (topic) => topic === MEMBERSHIP_TOPIC,
            handlers.routeMembership,
            handlers.droppedMembership,
          );
          yield* feeds.publish(f.notification("left", activation));
        }),
      );
      yield* handlers.missedMemberships(f.missed);
      assert.equal(connections.membershipOrder.retained, 0);
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "releases a membership whose live handling and recovery are both interrupted",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      yield* setUpSocket(f, "held");
      const activation = yield* activationOf(f.channel);
      const reading = yield* Deferred.make<void>();
      f.fixture.before("ParticipantRepository.stored", () =>
        Deferred.succeed(reading, undefined).pipe(Effect.andThen(Effect.never)),
      );
      const recovery = yield* Effect.forkChild(
        handlers.missedMemberships(f.missed),
      );
      yield* Deferred.await(reading);
      const announcing = yield* Deferred.make<void>();
      f.fixture.before("ParticipantRepository.findActive", () =>
        Deferred.succeed(announcing, undefined).pipe(
          Effect.andThen(Effect.never),
        ),
      );
      const live = yield* Effect.forkChild(
        handlers.membership(
          handlers.routeMembership(f.notification("joined", activation + 1)),
        ),
      );
      yield* Deferred.await(announcing);
      yield* Fiber.interrupt(live);
      yield* Fiber.interrupt(recovery);
      assert.equal(connections.membershipOrder.retained, 0);
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);
