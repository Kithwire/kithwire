import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Layer, PubSub } from "effect";
import { TestClock } from "effect/testing";
import { Access, deliveryDecision } from "../src/auth/access";
import {
  REVOCATION_CAPACITY,
  RevokedSessions,
} from "../src/auth/revoked-sessions";
import { PgListener } from "../src/db/pg-listener";
import { Metrics } from "../src/observability/metrics";
import { Connections } from "../src/ws/connections";
import { makeRevocationIngress } from "../src/ws/revocation-ingress";
import { sessionRevocationLayer } from "../src/ws/session-revocation";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { makeStubListener } from "./helpers/stub-listener";

it.effect(
  "only authenticated socket principals can authorize without a session read",
  () => {
    const fixture = deliveryFixture(1, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const p = fixture.principals[0]!;
      const channelId = fixture.channels[0]!.id;
      yield* (yield* Connections).add(fixture.makeConnection(0).connection, [
        channelId,
      ]);
      yield* access.require(p, "channel.read", { kind: "channel", channelId });
      yield* fixture.revokeSession(0);
      assert.strictEqual(
        (yield* Effect.flip(
          access.require({ ...p }, "channel.read", {
            kind: "channel",
            channelId,
          }),
        )).status,
        401,
      );
      yield* (yield* makeRevocationIngress)({ sid: p.sessionId });
      assert.strictEqual(
        (yield* Effect.flip(
          access.require(p, "channel.read", { kind: "channel", channelId }),
        )).status,
        401,
      );
    }).pipe(Effect.provide(fixture.layer));
  },
);

for (const kind of ["session", "user", "overflow"] as const)
  it.effect(
    `${kind} tombstones survive one sweep, prune after two, and keep denied sockets revoked`,
    () => {
      const fixture = deliveryFixture(2, 1, { snapshots: "on" });
      return Effect.gen(function* () {
        const access = yield* Access;
        const ingress = yield* makeRevocationIngress;
        const metrics = yield* Metrics;
        const connections = yield* Connections;
        const channelId = fixture.channels[0]!.id;
        for (let n = 0; n < 2; n++)
          yield* connections.add(fixture.makeConnection(n).connection, [
            channelId,
          ]);
        const { listener } = yield* makeStubListener;
        yield* Layer.build(sessionRevocationLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        yield* fixture.revokeSession(0);
        if (kind === "session")
          yield* ingress({ sid: fixture.principals[0]!.sessionId });
        if (kind === "user")
          yield* ingress({
            app: fixture.app.id,
            user_id: fixture.principals[0]!.userId,
          });
        if (kind === "overflow")
          for (let n = 0; n <= REVOCATION_CAPACITY; n++)
            yield* ingress({ sid: `revoked-${n}` });
        const telemetry = () =>
          Effect.promise(() => metrics.registry.metrics());
        const gauge =
          kind === "overflow"
            ? "kithwire_authorization_revocation_overflow"
            : "kithwire_authorization_revocation_tombstones";
        assert.include(yield* telemetry(), `${gauge} 1`);
        yield* TestClock.adjust("60 seconds");
        yield* fixture.idle;
        assert.include(yield* telemetry(), `${gauge} 1`);
        yield* TestClock.adjust("60 seconds");
        yield* fixture.idle;
        assert.include(yield* telemetry(), `${gauge} 0`);
        const delivery = yield* access.delivery(fixture.principals, [
          channelId,
        ]);
        assert.strictEqual(
          deliveryDecision(delivery, fixture.principals[0]!, channelId, 120000),
          "revoked",
        );
        assert.strictEqual(
          deliveryDecision(delivery, fixture.principals[1]!, channelId, 120000),
          "deliver",
        );
        fixture.clearStatements();
        yield* access.require(fixture.principals[1]!, "channel.read", {
          kind: "channel",
          channelId,
        });
        assert.deepStrictEqual(fixture.statements, []);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

it.effect(
  "rapid successful sweeps retain tombstones until older connection setups have expired",
  () => {
    const fixture = deliveryFixture(1, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const state = yield* RevokedSessions;
      const access = yield* Access;
      const channelId = fixture.channels[0]!.id;
      yield* (yield* Connections).add(fixture.makeConnection(0).connection, [
        channelId,
      ]);
      const { listener, reconnects } = yield* makeStubListener;
      yield* Layer.build(sessionRevocationLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      yield* (yield* makeRevocationIngress)({
        sid: fixture.principals[0]!.sessionId,
      });
      for (let n = 0; n < 2; n++) {
        yield* PubSub.publish(reconnects, undefined);
        yield* fixture.idle;
      }
      assert.strictEqual(state.tombstones, 1);
      const denied = yield* Effect.flip(
        access.require(fixture.principals[0]!, "channel.read", {
          kind: "channel",
          channelId,
        }),
      );
      assert.strictEqual(denied.status, 401);
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "an older successful sweep cannot restore reads after a newer failure",
  () => {
    const fixture = deliveryFixture(1, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const channelId = fixture.channels[0]!.id;
      yield* (yield* Connections).add(fixture.makeConnection(0).connection, [
        channelId,
      ]);
      const require = access.require(fixture.principals[0]!, "channel.read", {
        kind: "channel",
        channelId,
      });
      yield* require;
      const { listener, reconnects } = yield* makeStubListener;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.before("SessionRepository.activePrincipals", (n) => {
        if (n === 1)
          return Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
          );
        if (n === 2) return Effect.die("newer sweep failed");
        return Effect.void;
      });
      yield* Layer.build(sessionRevocationLayer).pipe(
        Effect.provideService(PgListener, listener),
      );
      yield* TestClock.adjust("59 seconds");
      yield* PubSub.publish(reconnects, undefined);
      yield* Deferred.await(started);
      yield* TestClock.adjust("1 second");
      yield* Deferred.succeed(release, undefined);
      yield* fixture.idle;
      fixture.clearStatements();
      yield* require;
      assert.include(fixture.statements, "SessionRepository.activePrincipals");
      fixture.before("SessionRepository.activePrincipals", undefined);
      yield* PubSub.publish(reconnects, undefined);
      yield* fixture.idle;
      yield* require;
      fixture.clearStatements();
      yield* require;
      assert.deepStrictEqual(fixture.statements, []);
    }).pipe(Effect.provide(fixture.layer));
  },
);
