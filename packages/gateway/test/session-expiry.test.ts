import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import type { Connection } from "../src/ws/connection";
import { SessionExpiry } from "../src/ws/session-expiry";

// A connection whose session expires `inMillis` from now, recording its closes.
const connectionExpiringIn = (inMillis: number) =>
  Effect.gen(function* () {
    const closes: Array<{ code: number; reason: string }> = [];
    const now = yield* Clock.currentTimeMillis;
    const connection: Connection = {
      id: crypto.randomUUID(),
      userId: "expiring-user",
      principal: {
        applicationId: "default",
        userId: "expiring-user",
        sessionId: crypto.randomUUID(),
        expiresAt: now + inMillis,
      },
      send: () => Effect.void,
      sendEncoded: () => Effect.void,
      close: (code, reason) => Effect.sync(() => closes.push({ code, reason })),
    };
    return { connection, closes };
  });

// Registers an expiry until the socket releases it.
const watched = (inMillis: number) =>
  Effect.gen(function* () {
    const { connection, closes } = yield* connectionExpiringIn(inMillis);
    const remove = (yield* SessionExpiry).addUnsafe(connection);
    return { closes, remove };
  });

const EXPIRED = [{ code: 4001, reason: "session_expired" }];

describe("SessionExpiry", () => {
  it.effect(
    "closes each connection with 4001 session_expired when its session expires, not before",
    () =>
      Effect.gen(function* () {
        const later = yield* watched(2000);
        const sooner = yield* watched(1000);

        yield* TestClock.adjust(999);
        assert.deepStrictEqual([sooner.closes, later.closes], [[], []]);
        yield* TestClock.adjust(1);
        assert.deepStrictEqual([sooner.closes, later.closes], [EXPIRED, []]);
        yield* TestClock.adjust(1000);
        assert.deepStrictEqual(later.closes, EXPIRED);
      }).pipe(Effect.provide(SessionExpiry.layer)),
  );

  it.effect(
    "honours a sooner expiry that arrives while it waits for a later one",
    () =>
      Effect.gen(function* () {
        const later = yield* watched(60_000);
        yield* TestClock.adjust(10);
        const sooner = yield* watched(100);

        yield* TestClock.adjust(100);
        assert.deepStrictEqual([sooner.closes, later.closes], [EXPIRED, []]);
      }).pipe(Effect.provide(SessionExpiry.layer)),
  );

  it.effect(
    "never closes a connection whose socket ended first, and closes one already expired at once",
    () =>
      Effect.gen(function* () {
        const gone = yield* watched(1000);
        gone.remove();
        const expired = yield* watched(0);
        yield* TestClock.adjust(0);
        assert.deepStrictEqual(expired.closes, EXPIRED);

        yield* TestClock.adjust(2000);
        assert.deepStrictEqual(gone.closes, []);
      }).pipe(Effect.provide(SessionExpiry.layer)),
  );
});
