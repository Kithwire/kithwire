import { RevokedSessions } from "../src/auth/revoked-sessions";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Layer, Option, PubSub } from "effect";
import { TestClock } from "effect/testing";
import { Access, deliveryDecision } from "../src/auth/access";
import { AuthorizationSnapshots } from "../src/auth/authorization-snapshots";
import { PgListener } from "../src/db/pg-listener";
import { Connections } from "../src/ws/connections";
import { sessionRevocationLayer } from "../src/ws/session-revocation";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { makeStubListener } from "./helpers/stub-listener";

for (const snapshots of ["on", "off"] as const)
  describe(`authorization snapshots ${snapshots}`, () => {
    it.effect(
      "a warm ephemeral authorization and delivery uses zero statements when enabled",
      () => {
        const fixture = deliveryFixture(2, 1, { snapshots });
        return Effect.gen(function* () {
          const access = yield* Access;
          const connections = yield* Connections;
          const channelId = fixture.channels[0]!.id;
          for (let n = 0; n < 2; n++)
            yield* connections.add(fixture.makeConnection(n).connection, [
              channelId,
            ]);
          const authorize = access.require(
            fixture.principals[0]!,
            "message.send",
            { kind: "channel", channelId },
          );
          yield* authorize;
          yield* access.delivery(fixture.principals, [channelId]);
          fixture.clearStatements();
          yield* authorize;
          const delivery = yield* access.delivery(fixture.principals, [
            channelId,
          ]);
          assert.strictEqual(
            deliveryDecision(delivery, fixture.principals[1]!, channelId, 0),
            "deliver",
          );
          assert.lengthOf(fixture.statements, snapshots === "on" ? 0 : 6);
        }).pipe(Effect.provide(fixture.layer));
      },
    );

    it.effect(
      "membership removal and policy changes deny the next request and delivery",
      () => {
        const fixture = deliveryFixture(2, 1, { snapshots });
        return Effect.gen(function* () {
          const access = yield* Access;
          const connections = yield* Connections;
          const channelId = fixture.channels[0]!.id;
          const principal = fixture.principals[1]!;
          yield* connections.add(fixture.makeConnection(1).connection, [
            channelId,
          ]);
          const authorize = access.require(principal, "message.send", {
            kind: "channel",
            channelId,
          });
          yield* authorize;
          yield* fixture.setPolicy({
            preset: "collaborative",
            deny: { member: ["message.send"] },
          });
          yield* connections.invalidateAuthorization(fixture.app.id);
          assert.isTrue(Exit.isFailure(yield* Effect.exit(authorize)));
          yield* fixture.removeMember(1);
          yield* connections.invalidateAuthorization(fixture.app.id, channelId);
          assert.isTrue(Exit.isFailure(yield* Effect.exit(authorize)));
          const delivery = yield* access.delivery([principal], [channelId]);
          assert.strictEqual(
            deliveryDecision(delivery, principal, channelId, 0),
            "denied",
          );
        }).pipe(Effect.provide(fixture.layer));
      },
    );

    it.effect(
      "a failed miss denies inbound authority and marks delivery unavailable",
      () => {
        const fixture = deliveryFixture(1, 1, { snapshots });
        return Effect.gen(function* () {
          const access = yield* Access;
          const channelId = fixture.channels[0]!.id;
          yield* (yield* Connections).add(
            fixture.makeConnection(0).connection,
            [channelId],
          );
          yield* fixture.withoutTable(
            "channel_participants",
            Effect.gen(function* () {
              assert.isTrue(
                Exit.isFailure(
                  yield* Effect.exit(
                    access.require(fixture.principals[0]!, "channel.read", {
                      kind: "channel",
                      channelId,
                    }),
                  ),
                ),
              );
              const delivery = yield* access.delivery(fixture.principals, [
                channelId,
              ]);
              assert.isTrue(delivery.unavailableChannels.has(channelId));
            }),
          );
        }).pipe(Effect.provide(fixture.layer));
      },
    );

    it.effect(
      "kithwire_auth denies another socket of the same session before the first close completes",
      () => {
        const fixture = deliveryFixture(1, 1, { snapshots });
        return Effect.gen(function* () {
          const access = yield* Access;
          const connections = yield* Connections;
          const channelId = fixture.channels[0]!.id;
          const first = fixture.makeConnection(0);
          const second = fixture.makeConnection(0);
          second.connection = { ...second.connection, id: "second" };
          const closing = yield* Deferred.make<void>();
          first.connection.close = () =>
            Deferred.succeed(closing, undefined).pipe(
              Effect.andThen(Effect.never),
            );
          yield* connections.add(first.connection, [channelId]);
          yield* connections.add(second.connection, [channelId]);
          const { notifications, listener } = yield* makeStubListener;
          yield* Layer.build(sessionRevocationLayer).pipe(
            Effect.provideService(PgListener, listener),
          );
          const authorize = access.require(
            second.connection.principal,
            "message.send",
            { kind: "channel", channelId },
          );
          yield* authorize;
          const queued = yield* access.delivery(fixture.principals, [
            channelId,
          ]);
          yield* fixture.revokeSession(0);
          yield* PubSub.publish(notifications, {
            processId: 1,
            channel: "kithwire_auth",
            payload: JSON.stringify({
              sid: first.connection.principal.sessionId,
            }),
          });
          yield* Deferred.await(closing);
          assert.isTrue(Exit.isFailure(yield* Effect.exit(authorize)));
          assert.strictEqual(
            deliveryDecision(queued, second.connection.principal, channelId, 0),
            snapshots === "on" ? "revoked" : "deliver",
          );
        }).pipe(Effect.provide(fixture.layer));
      },
    );

    it.effect(
      "the 60 second sweep flushes a lost policy notification and denies a missed revocation",
      () => {
        const fixture = deliveryFixture(2, 1, { snapshots });
        return Effect.gen(function* () {
          const access = yield* Access;
          const connections = yield* Connections;
          const channelId = fixture.channels[0]!.id;
          const member = fixture.makeConnection(1);
          const healthy = fixture.makeConnection(0);
          yield* fixture.setAdmin(0, false);
          yield* connections.add(healthy.connection, [channelId]);
          const closed = yield* Deferred.make<void>();
          member.connection.close = () =>
            Deferred.succeed(closed, undefined).pipe(Effect.asVoid);
          yield* connections.add(member.connection, [channelId]);
          const { listener } = yield* makeStubListener;
          yield* Layer.build(sessionRevocationLayer).pipe(
            Effect.provideService(PgListener, listener),
          );
          yield* access.require(member.connection.principal, "message.send", {
            kind: "channel",
            channelId,
          });
          yield* fixture.setPolicy({
            preset: "collaborative",
            deny: { member: ["message.send"] },
          });
          yield* fixture.revokeSession(1);
          yield* TestClock.adjust("60 seconds");
          yield* Deferred.await(closed);
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                access.require(member.connection.principal, "message.send", {
                  kind: "channel",
                  channelId,
                }),
              ),
            ),
          );
          const healthyDenial = yield* Effect.flip(
            access.require(healthy.connection.principal, "message.send", {
              kind: "channel",
              channelId,
            }),
          );
          assert.strictEqual(healthyDenial.status, 403);
          const cache = yield* AuthorizationSnapshots;
          const policy = yield* cache.application(fixture.app.id);
          assert.deepStrictEqual(Option.getOrThrow(policy), {
            preset: "collaborative",
            deny: { member: ["message.send"] },
          });
        }).pipe(Effect.provide(fixture.layer));
      },
    );
  });

it.effect(
  "an invalidation during a real miss prevents that generation from authorizing a request",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const connections = yield* Connections;
      const channelId = fixture.channels[0]!.id;
      const principal = fixture.principals[1]!;
      yield* connections.add(fixture.makeConnection(1).connection, [channelId]);
      fixture.before("ChannelRepository.authorization", (read) =>
        read === 1
          ? fixture
              .removeMember(1)
              .pipe(
                Effect.andThen(
                  connections.invalidateAuthorization(
                    fixture.app.id,
                    channelId,
                  ),
                ),
                Effect.asVoid,
              )
          : Effect.void,
      );
      const require = access.require(principal, "message.send", {
        kind: "channel",
        channelId,
      });
      assert.isTrue(Exit.isFailure(yield* Effect.exit(require)));
      assert.strictEqual((yield* Effect.flip(require)).status, 403);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "listener reconnect flushes REST-only snapshots before another authorization",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const principal = fixture.principals[1]!;
      const channelId = fixture.channels[0]!.id;
      const { reconnects, listener } = yield* makeStubListener;
      yield* Layer.build(sessionRevocationLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      const require = access.require(principal, "message.send", {
        kind: "channel",
        channelId,
      });
      yield* require;
      yield* fixture.removeMember(1);
      yield* PubSub.publish(reconnects, undefined);
      yield* fixture.idle;
      assert.strictEqual((yield* Effect.flip(require)).status, 403);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "sweeps keep flushing lost changes while a revoked socket's close is blocked",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const connections = yield* Connections;
      const channelId = fixture.channels[0]!.id;
      const blocked = fixture.makeConnection(0);
      const healthy = fixture.makeConnection(1);
      const closing = yield* Deferred.make<void>();
      blocked.connection.close = () =>
        Deferred.succeed(closing, undefined).pipe(Effect.andThen(Effect.never));
      yield* connections.add(blocked.connection, [channelId]);
      yield* connections.add(healthy.connection, [channelId]);
      const { listener } = yield* makeStubListener;
      yield* Layer.build(sessionRevocationLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      yield* fixture.revokeSession(0);
      yield* TestClock.adjust("60 seconds");
      yield* Deferred.await(closing);
      const require = access.require(
        healthy.connection.principal,
        "message.send",
        { kind: "channel", channelId },
      );
      yield* require;
      yield* fixture.setPolicy({
        preset: "collaborative",
        deny: { member: ["message.send"] },
      });
      yield* TestClock.adjust("60 seconds");
      yield* fixture.idle;
      assert.strictEqual((yield* Effect.flip(require)).status, 403);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "a failed sweep retains closes queued by an earlier successful sweep",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const first = fixture.makeConnection(0);
      const second = fixture.makeConnection(1);
      const closing = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      first.connection.close = () =>
        Deferred.succeed(closing, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
      const channelId = fixture.channels[0]!.id;
      yield* connections.add(first.connection, [channelId]);
      yield* connections.add(second.connection, [channelId]);
      const { listener, notifications } = yield* makeStubListener;
      yield* Layer.build(sessionRevocationLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      yield* fixture.revokeSession(0);
      yield* PubSub.publish(notifications, {
        processId: 1,
        channel: "kithwire_auth",
        payload: JSON.stringify({ sid: first.connection.principal.sessionId }),
      });
      yield* Deferred.await(closing);
      yield* fixture.revokeSession(1);
      yield* TestClock.adjust("60 seconds");
      yield* fixture.idle;
      yield* fixture.withoutTable(
        "sessions",
        TestClock.adjust("60 seconds").pipe(Effect.andThen(fixture.idle)),
      );
      yield* Deferred.succeed(release, undefined);
      yield* fixture.idle;
      assert.deepStrictEqual(second.closes, [4001]);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "off mode ignores local tombstones and sweep denials and reads the persisted session",
  () => {
    const fixture = deliveryFixture(1, 1, { snapshots: "off" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const revoked = yield* RevokedSessions;
      const principal = fixture.principals[0]!;
      const channelId = fixture.channels[0]!.id;
      yield* (yield* Connections).add(fixture.makeConnection(0).connection, [
        channelId,
      ]);
      revoked.revoke({ sid: principal.sessionId });
      revoked.deny(principal);
      assert.include(
        yield* access.require(principal, "channel.read", {
          kind: "channel",
          channelId,
        }),
        "channel.read",
      );
      assert.include(fixture.statements, "SessionRepository.activePrincipals");
      const delivery = yield* access.delivery([principal], [channelId]);
      assert.strictEqual(
        deliveryDecision(delivery, principal, channelId, 0),
        "deliver",
      );
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "off mode sweeps close revoked sockets even while the notification close worker is blocked",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "off" });
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const channelId = fixture.channels[0]!.id;
      const first = fixture.makeConnection(0);
      const second = fixture.makeConnection(1);
      const closing = yield* Deferred.make<void>();
      first.connection.close = () =>
        Deferred.succeed(closing, undefined).pipe(Effect.andThen(Effect.never));
      yield* connections.add(first.connection, [channelId]);
      yield* connections.add(second.connection, [channelId]);
      const { listener, notifications } = yield* makeStubListener;
      yield* Layer.build(sessionRevocationLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      yield* fixture.revokeSession(0);
      yield* PubSub.publish(notifications, {
        processId: 1,
        channel: "kithwire_auth",
        payload: JSON.stringify({ sid: first.connection.principal.sessionId }),
      });
      yield* Deferred.await(closing);
      yield* fixture.revokeSession(1);
      yield* TestClock.adjust("60 seconds");
      yield* fixture.idle;
      assert.deepStrictEqual(second.closes, [4001]);
    }).pipe(Effect.provide(fixture.layer));
  },
);
