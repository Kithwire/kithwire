import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Layer } from "effect";
import { makeListenerFeeds } from "../src/db/listener-feeds";
import { ParticipantRepository } from "../src/db/participants";
import { PgListener } from "../src/db/pg-listener";
import { DEFAULT_FANOUT_RETRY } from "../src/fanout/fanout-retry";
import { membershipKey } from "../src/fanout/membership-recovery";
import {
  FANOUTS_IN_FLIGHT,
  makeNotificationHandlers,
  notifierLayer,
} from "../src/fanout/notifier";
import { MEMBERSHIP_TOPIC } from "../src/fanout/notify-topics";
import { Connections } from "../src/ws/connections";
import {
  MEMBERSHIP_READ_ATTEMPTS,
  makeMembershipRecheck,
} from "../src/ws/membership-recheck";
import { captureLogs } from "./helpers/effect-logs";
import {
  activationOf,
  membershipFixture as fixtureFor,
  rejoin,
  setUpSocket,
} from "./helpers/membership-fixture";

// setup's re-read against membership changes handled at any point
// of it, and what the notifier leaves when it closes.

it.effect(
  "keeps a join handled after the re-read returned, just before the socket's channels are written",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const handlers = yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
      yield* f.fixture.removeMember(2);
      const socket = (yield* setUpSocket(f, "starting")).connection;
      // The rejoin is handled once, between the read and the write.
      let pending = true;
      const recheck = yield* makeMembershipRecheck.pipe(
        Effect.provideService(Connections, {
          ...connections,
          reconcileMemberships: (connection, read, decisions) =>
            Effect.gen(function* () {
              if (pending) {
                pending = false;
                const activation = yield* rejoin(f.channel);
                yield* handlers.membership(
                  handlers.routeMembership(
                    f.notification("joined", activation),
                  ),
                );
              }
              return yield* connections.reconcileMemberships(
                connection,
                read,
                decisions,
              );
            }),
        }),
      );
      yield* recheck(socket);
      assert.deepEqual(
        [...(yield* connections.channelsOf(socket))],
        [f.channel],
      );
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);

it.effect.each(["own", "a peer's"] as const)(
  "with %s membership changing during every re-read",
  (mode) => {
    const f = fixtureFor();
    const logs = captureLogs();
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const participants = yield* ParticipantRepository;
      const socket = (yield* setUpSocket(f, "starting")).connection;
      const user =
        mode === "own" ? socket.principal : f.peer!.connection.principal;
      const activation = yield* activationOf(f.channel);
      let reads = 0;
      const getUserMemberships = (userId: string, applicationId: string) =>
        participants.getUserMemberships(userId, applicationId).pipe(
          Effect.tap(() => {
            reads += 1;
            return connections.addChannelMember(
              f.channel,
              user,
              { activation, joinedAt: new Date().toISOString() },
              connections.membershipOrder.next(),
            );
          }),
        );
      const recheck = yield* makeMembershipRecheck.pipe(
        Effect.provideService(ParticipantRepository, {
          ...participants,
          getUserMemberships,
        }),
      );
      const exit = yield* Effect.exit(recheck(socket));
      const gaveUp = logs.entries.some((entry) =>
        entry.message.includes("Socket setup gave up reading memberships"),
      );
      if (mode === "own") {
        // Setup fails (the socket closes 1011 and the client reconnects),
        // logged as such.
        assert.equal(reads, MEMBERSHIP_READ_ATTEMPTS);
        assert.equal(exit._tag, "Failure");
        assert.isTrue(gaveUp);
      } else {
        assert.equal(reads, 1);
        assert.equal(exit._tag, "Success");
        assert.isFalse(gaveUp);
      }
    }).pipe(Effect.provide(f.layer), Effect.provide(logs.layer), Effect.scoped);
  },
);

it.effect(
  "releases every membership the notifier had taken but not handled when it closes while Connections stays",
  () => {
    const f = fixtureFor();
    return Effect.gen(function* () {
      const order = (yield* Connections).membershipOrder;
      const participants = yield* ParticipantRepository;
      const users = Array.from(
        { length: FANOUTS_IN_FLIGHT + 64 },
        (_, i) => `prefetched-${i}`,
      );
      const full = yield* Deferred.make<void>();
      let started = 0;
      // Every handler blocks, so the stream holds the rest.
      const findActive = () =>
        Effect.gen(function* () {
          if (++started === FANOUTS_IN_FLIGHT)
            yield* Deferred.succeed(full, undefined);
          return yield* Effect.never;
        });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const feeds = yield* makeListenerFeeds(users.length);
          const listener = PgListener.of({
            established: Effect.succeed(true),
            openFeed: (accepts, route, dropped) =>
              feeds.open(accepts, route, dropped).pipe(
                Effect.tap(() =>
                  accepts?.(MEMBERSHIP_TOPIC)
                    ? Effect.forEach(
                        users,
                        (user) =>
                          feeds.publish({
                            channel: MEMBERSHIP_TOPIC,
                            processId: 0,
                            payload: JSON.stringify({
                              application_id: f.fixture.app.id,
                              channel_id: f.channel,
                              user_id: user,
                              action: "updated",
                              activation: 1,
                              joined_at: new Date(0).toISOString(),
                              role: "member",
                            }),
                          }),
                        { discard: true },
                      )
                    : Effect.void,
                ),
              ),
          });
          yield* Layer.build(notifierLayer(DEFAULT_FANOUT_RETRY)).pipe(
            Effect.provideService(PgListener, listener),
            Effect.provideService(ParticipantRepository, {
              ...participants,
              findActive,
            }),
          );
          yield* Deferred.await(full);
        }),
      );
      // A recovery of them all decides and releases each.
      const keys = users.map((user) => membershipKey(f.channel, user));
      const barrier = order.beginRecovery(keys);
      for (const key of keys) order.admitRecovered(key, barrier);
      assert.equal(order.retained, 0);
    }).pipe(Effect.provide(f.layer), Effect.scoped);
  },
);
