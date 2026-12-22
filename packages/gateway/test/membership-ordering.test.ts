import { assert, it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { makeListenerFeeds } from "../src/db/listener-feeds";
import { DEFAULT_FANOUT_RETRY } from "../src/fanout/fanout-retry";
import { watchMembershipCatchup } from "../src/fanout/membership-catchup";
import { makeNotificationHandlers } from "../src/fanout/notifier";
import { MEMBERSHIP_TOPIC } from "../src/fanout/notify-topics";
import { Connections } from "../src/ws/connections";
import {
  activationOf,
  frameTypes as types,
  membershipFixture as fixtureFor,
  rejoin,
  setUpSocket,
} from "./helpers/membership-fixture";

// live membership notifications and recovered memberships are
// applied in ingress order per membership, so neither a live change that
// does not touch the registry nor an older queued notification can leave a
// socket's channels different from what Postgres holds. user-2 is an active
// member of the channel in Postgres throughout.
it.effect(
  "registers a missed join although a live role update of that membership is handled while recovery reads",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      yield* watchMembershipCatchup;
      yield* connections.add(f.peer!.connection, [f.channel]);
      // The join was missed: user-2's socket is not in the channel.
      yield* connections.add(f.member!.connection, []);
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const activation = yield* activationOf(f.channel);
      f.fixture.before("ParticipantRepository.stored", () =>
        handlers.membership(f.notification("updated", activation)),
      );
      yield* handlers.missedMemberships(f.missed);
      assert.deepEqual(
        [...(yield* connections.channelsOf(f.member!.connection))],
        [f.channel],
      );
      assert.include(types(f.member!.frames), "participant.joined:user-2");
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "keeps a recovered rejoin when the older leave still queued in the feed is handled after it",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      yield* watchMembershipCatchup;
      yield* connections.add(f.peer!.connection, [f.channel]);
      yield* connections.add(f.member!.connection, [f.channel]);
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const feeds = yield* makeListenerFeeds(1);
      const feed = yield* feeds.open(
        (topic) => topic === MEMBERSHIP_TOPIC,
        handlers.routeMembership,
      );
      // A backlog of one: the leave is queued, the later rejoin is dropped.
      const activation = yield* activationOf(f.channel);
      yield* feeds.publish(f.notification("left", activation - 1));
      yield* feeds.publish(f.notification("joined", activation));
      // The missed stream is drained first, then the queued leave.
      const [missed] = yield* feed.missed.pipe(
        Stream.take(1),
        Stream.runCollect,
      );
      assert.deepEqual(missed!.memberships, f.missed.memberships);
      yield* handlers.missedMemberships(missed!);
      const [left] = yield* feed.notifications.pipe(
        Stream.take(1),
        Stream.runCollect,
      );
      yield* handlers.membership(left!);
      assert.deepEqual(
        [...(yield* connections.channelsOf(f.member!.connection))],
        [f.channel],
      );
      assert.notInclude(types(f.peer!.frames), "participant.left:user-2");
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "keeps a departure handled live while recovery reads, newer than the join it read",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      yield* watchMembershipCatchup;
      yield* connections.add(f.peer!.connection, [f.channel]);
      yield* connections.add(f.member!.connection, []);
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      // The read sees user-2 active; the departure commits after it and is
      // handled first, so it is the newer state.
      const activation = yield* activationOf(f.channel);
      f.fixture.before("ParticipantRepository.stored", () =>
        handlers.membership(
          handlers.routeMembership(f.notification("left", activation)),
        ),
      );
      yield* handlers.missedMemberships(f.missed);
      assert.deepEqual(
        [...(yield* connections.channelsOf(f.member!.connection))],
        [],
      );
      assert.deepEqual(f.member!.frames, []);
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect.each(["no local socket", "every socket reconnecting"] as const)(
  "keeps a socket set up after a recovery with %s in its stored channel when an older queued leave is handled",
  (mode) => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const feeds = yield* makeListenerFeeds(1);
      const feed = yield* feeds.open(
        (topic) => topic === MEMBERSHIP_TOPIC,
        handlers.routeMembership,
      );
      yield* connections.add(f.member!.connection, [f.channel]);
      if (mode === "no local socket")
        connections.removeUnsafe(f.member!.connection);
      // user-2 leaves and rejoins; with a backlog of one the leave is
      // queued and the rejoin dropped.
      const activation = yield* activationOf(f.channel);
      yield* f.fixture.removeMember(2);
      yield* feeds.publish(f.notification("left", activation));
      const rejoined = yield* rejoin(f.channel);
      yield* feeds.publish(f.notification("joined", rejoined));
      if (mode === "every socket reconnecting")
        yield* feeds.reconnected({
          topics: new Set([MEMBERSHIP_TOPIC]),
          channels: new Set(),
          memberships: [],
        });
      const [missed] = yield* feed.missed.pipe(
        Stream.take(1),
        Stream.runCollect,
      );
      yield* handlers.missedMemberships(missed!);
      if (mode === "every socket reconnecting") {
        assert.deepEqual(f.member!.closes, [1011]);
        connections.removeUnsafe(f.member!.connection);
      }
      const reconnected = (yield* setUpSocket(f, "reconnected")).connection;
      // A peer's socket set up now is told nothing older than its read.
      const peer = yield* setUpSocket(f, "peer", 0);
      assert.deepEqual(
        [...(yield* connections.channelsOf(reconnected))],
        [f.channel],
      );
      const [left] = yield* feed.notifications.pipe(
        Stream.take(1),
        Stream.runCollect,
      );
      yield* handlers.membership(left!);
      assert.deepEqual(
        [...(yield* connections.channelsOf(reconnected))],
        [f.channel],
      );
      assert.notInclude(types(peer.frames), "participant.left:user-2");
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "keeps a recovered join when a role update and the older leave queued before it finish in reverse order",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      yield* connections.add(f.member!.connection, []);
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const activation = yield* activationOf(f.channel);
      const left = handlers.routeMembership(
        f.notification("left", activation - 1),
      );
      const updated = handlers.routeMembership(
        f.notification("updated", activation),
      );
      yield* handlers.missedMemberships(f.missed);
      yield* handlers.membership(updated);
      yield* handlers.membership(left);
      assert.deepEqual(
        [...(yield* connections.channelsOf(f.member!.connection))],
        [f.channel],
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect(
  "keeps a socket whose setup read a rejoin when the older queued leave and the rejoin are handled after it",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      const feeds = yield* makeListenerFeeds(2);
      const feed = yield* feeds.open(
        (topic) => topic === MEMBERSHIP_TOPIC,
        handlers.routeMembership,
      );
      const activation = yield* activationOf(f.channel);
      yield* f.fixture.removeMember(2);
      yield* feeds.publish(f.notification("left", activation));
      const rejoined = yield* rejoin(f.channel);
      yield* feeds.publish(f.notification("joined", rejoined));
      // Set up after both arrived, before either is handled.
      const socket = (yield* setUpSocket(f, "fresh")).connection;
      const queued = yield* feed.notifications.pipe(
        Stream.take(2),
        Stream.runCollect,
      );
      yield* handlers.membership(queued[0]!);
      assert.deepEqual(
        [...(yield* connections.channelsOf(socket))],
        [f.channel],
      );
      yield* handlers.membership(queued[1]!);
      assert.deepEqual(
        [...(yield* connections.channelsOf(socket))],
        [f.channel],
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);
