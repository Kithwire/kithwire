import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, PubSub } from "effect";
import { TestClock } from "effect/testing";
import { type Notification, PgListener } from "../src/db/pg-listener";
import { capabilityRefreshLayer } from "../src/ws/capability-refresh";
import { Connections } from "../src/ws/connections";
import type { SessionCloseSite } from "../src/ws/session-close";
import { sessionRevocationLayer } from "../src/ws/session-revocation";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { captureLogs } from "./helpers/effect-logs";
import { makeStubListener } from "./helpers/stub-listener";

const SWEEP_INTERVAL_MS = 60_000;

// The one line every 4001 close writes, with the connection it ends.
const sessionCloses = (logs: ReturnType<typeof captureLogs>) =>
  logs.entries
    .filter((entry) => entry.message === "WebSocket session closed")
    .map(({ annotations }) => ({
      closeCode: annotations["closeCode"],
      closeReason: annotations["closeReason"],
      closeSite: annotations["closeSite"],
      connId: annotations["connId"],
    }));

const revokedAt = (site: SessionCloseSite) => [
  {
    closeCode: 4001,
    closeReason: "session_revoked",
    closeSite: site,
    connId: "connection-0",
  },
];

// Two members of one channel, user-0's session revoked; `act` makes the
// gateway notice, through the stub listener's notifications.
const closeRevokedSession = <R>(
  layer: Layer.Layer<never, never, R>,
  act: (
    fixture: ReturnType<typeof deliveryFixture>,
    notifications: PubSub.PubSub<Notification>,
  ) => Effect.Effect<unknown, never, Connections>,
) => {
  const fixture = deliveryFixture(2);
  const logs = captureLogs();
  return Effect.gen(function* () {
    const connections = yield* Connections;
    const channel = fixture.channels[0]!.id;
    const [revoked, kept] = [
      fixture.makeConnection(0),
      fixture.makeConnection(1),
    ];
    yield* connections.add(revoked.connection, [channel]);
    yield* connections.add(kept.connection, [channel]);
    const stub = yield* makeStubListener;
    yield* Layer.build(layer).pipe(
      Effect.provideService(PgListener, stub.listener),
    );
    yield* fixture.revokeSession(0);
    yield* act(fixture, stub.notifications);
    yield* fixture.idle;
    assert.deepStrictEqual(revoked.closes, [4001]);
    assert.deepStrictEqual(kept.closes, []);
    return sessionCloses(logs);
  }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
};

describe("4001 close logs", () => {
  it.effect("names the session sweep", () =>
    Effect.gen(function* () {
      const closes = yield* closeRevokedSession(sessionRevocationLayer, () =>
        TestClock.adjust(SWEEP_INTERVAL_MS),
      );
      assert.deepStrictEqual(closes, revokedAt("sweep"));
    }),
  );

  it.effect("names a revocation notification", () =>
    Effect.gen(function* () {
      const closes = yield* closeRevokedSession(
        sessionRevocationLayer,
        (fixture, notifications) =>
          PubSub.publish(notifications, {
            processId: 1,
            channel: "kithwire_auth",
            payload: JSON.stringify({ sid: fixture.principals[0]!.sessionId }),
          }),
      );
      assert.deepStrictEqual(closes, revokedAt("revocation"));
    }),
  );

  it.effect("names a capability refresh", () =>
    Effect.gen(function* () {
      const closes = yield* closeRevokedSession(
        capabilityRefreshLayer,
        (fixture, notifications) =>
          PubSub.publish(notifications, {
            processId: 1,
            channel: "kithwire_control",
            payload: JSON.stringify({ app: fixture.app.id }),
          }),
      );
      assert.deepStrictEqual(closes, revokedAt("capability_refresh"));
    }),
  );

  it.effect("names a broadcast's delivery authorization", () =>
    Effect.gen(function* () {
      const closes = yield* closeRevokedSession(Layer.empty, (fixture) =>
        Effect.gen(function* () {
          const connections = yield* Connections;
          const channel = fixture.channels[0]!.id;
          yield* connections.broadcastToChannel(channel, {
            type: "typing.update",
            channel_id: channel,
            user_id: "user-1",
            is_typing: true,
          });
        }),
      );
      assert.deepStrictEqual(closes, revokedAt("delivery"));
    }),
  );
});
