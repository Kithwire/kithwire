import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { PgListener } from "../src/db/pg-listener";
import { makeStubListener } from "./helpers/stub-listener";
import { Connections } from "../src/ws/connections";
import { sessionRevocationLayer } from "../src/ws/session-revocation";
import { deliveryFixture, SESSION_READ } from "./helpers/delivery-fixture";

const SWEEP_INTERVAL_MS = 60_000;

// A listener whose feed never notifies: what a lost notification looks like.
const silentListener = Effect.map(makeStubListener, ({ listener }) => listener);

describe("session revocation", () => {
  it.effect(
    "closes a revoked socket at the minute's sweep when no notification came",
    () => {
      const fixture = deliveryFixture(2);
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const [revoked, kept] = [
          fixture.makeConnection(0),
          fixture.makeConnection(1),
        ];
        const channel = fixture.channels[0]!.id;
        yield* connections.add(revoked.connection, [channel]);
        yield* connections.add(kept.connection, [channel]);
        yield* Layer.build(sessionRevocationLayer).pipe(
          Effect.provideService(PgListener, yield* silentListener),
        );
        yield* fixture.revokeSession(0);

        yield* TestClock.adjust(SWEEP_INTERVAL_MS - 1);
        yield* fixture.idle;
        assert.deepStrictEqual(revoked.closes, []);

        yield* TestClock.adjust(1);
        yield* fixture.idle;
        assert.deepStrictEqual(revoked.closes, [4001]);
        assert.deepStrictEqual(revoked.closeReasons, ["session_revoked"]);
        assert.deepStrictEqual(kept.closes, []);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
  // Found under load (S2, 10,000 users): sockets that connected while the
  // sweep's session read was in flight were not in what it read, and were
  // closed as revoked, logging valid users out.
  it.effect(
    "keeps a socket that connected while the sweep was reading sessions",
    () => {
      const fixture = deliveryFixture(2);
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const [early, late] = [
          fixture.makeConnection(0),
          fixture.makeConnection(1),
        ];
        const channel = fixture.channels[0]!.id;
        yield* connections.add(early.connection, [channel]);
        yield* Layer.build(sessionRevocationLayer).pipe(
          Effect.provideService(PgListener, yield* silentListener),
        );
        fixture.before(SESSION_READ, () =>
          connections.add(late.connection, [channel]),
        );

        yield* TestClock.adjust(SWEEP_INTERVAL_MS);
        yield* fixture.idle;
        assert.deepStrictEqual(early.closes, []);
        assert.deepStrictEqual(late.closes, []);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

it.effect("off-mode periodic sweeps survive a close defect", () => {
  const fixture = deliveryFixture(1, 1, { snapshots: "off" });
  return Effect.gen(function* () {
    const connections = yield* Connections;
    const recipient = fixture.makeConnection(0);
    const close = recipient.connection.close;
    recipient.connection.close = () => Effect.die("close failed");
    yield* connections.add(recipient.connection, [fixture.channels[0]!.id]);
    yield* Layer.build(sessionRevocationLayer).pipe(
      Effect.provideService(PgListener, yield* silentListener),
    );
    yield* fixture.revokeSession(0);
    yield* TestClock.adjust(SWEEP_INTERVAL_MS);
    yield* fixture.idle;
    recipient.connection.close = close;
    yield* TestClock.adjust(SWEEP_INTERVAL_MS);
    yield* fixture.idle;
    assert.deepStrictEqual(recipient.closes, [4001]);
  }).pipe(Effect.provide(fixture.layer));
});
