import { Duplex } from "node:stream";
import { assert, it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { HeartbeatSockets } from "../src/ws/heartbeat-web-socket";
import { Metrics } from "../src/observability/metrics";

// Real ws framing over an in-memory TCP endpoint. Time belongs to TestClock.
class Wire extends Duplex {
  bytesRead = 0;
  answer = true;
  readonly pings: number[] = [];
  constructor(private readonly now: () => number) {
    super();
  }
  setTimeout() {
    return this;
  }
  setNoDelay() {
    return this;
  }
  override _read() {}
  override _write(data: Buffer, _encoding: string, done: () => void) {
    if (data[0] === 0x89) {
      this.pings.push(this.now());
      if (this.answer) {
        this.bytesRead += 6;
        this.push(Buffer.from([0x8a, 0x80, 0, 0, 0, 0]));
      }
    }
    done();
  }
}

const fixture = Effect.gen(function* () {
  const sockets = yield* HeartbeatSockets;
  const clock = yield* Clock.Clock;
  const add = () => {
    const wire = new Wire(() => clock.currentTimeMillisUnsafe());
    const socket = new sockets.WebSocket(null, undefined, { autoPong: true });
    // ws server's internal acquisition, also exercised by the real TCP suites.
    (
      socket as unknown as {
        setSocket: (
          wire: Duplex,
          head: Buffer,
          options: { maxPayload: number; allowSynchronousEvents: boolean },
        ) => void;
      }
    ).setSocket(wire, Buffer.alloc(0), {
      maxPayload: 65536,
      allowSynchronousEvents: true,
    });
    socket.once("close", sockets.addUnsafe(socket));
    return { wire, socket };
  };
  yield* Effect.addFinalizer(() => sockets.terminateAll);
  return { add, sockets };
});

it.effect("bounds one heartbeat tick to a slice of the socket population", () =>
  Effect.gen(function* () {
    const { add, sockets } = yield* fixture;
    const peers = Array.from({ length: 15000 }, add);
    yield* Effect.forkScoped(Effect.forever(sockets.ping));
    yield* TestClock.adjust(10);
    const count = peers.reduce((n, peer) => n + peer.wire.pings.length, 0);
    assert.isAtMost(count, Math.ceil(peers.length / 512));
  }).pipe(
    Effect.scoped,
    Effect.provide(HeartbeatSockets.layer(5120)),
    Effect.provide(Metrics.layer),
  ),
);

const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(HeartbeatSockets.layer(5120)),
    Effect.provide(Metrics.layer),
  );

it.effect(
  "pings every survivor once per its own interval across joins and departures",
  () =>
    Effect.gen(function* () {
      const { add, sockets } = yield* fixture;
      const peers = Array.from({ length: 1025 }, add);
      yield* Effect.forkScoped(Effect.forever(sockets.ping));
      yield* TestClock.adjust(2560);
      // Close both already-pinged and not-yet-pinged sockets in this rotation.
      const departing = peers.filter((_, i) => i % 3 === 0);
      const survivors = peers.filter((_, i) => i % 3 !== 0);
      for (const peer of departing) peer.socket.terminate();
      const atClose = departing.map((peer) => peer.wire.pings.length);
      const joinedAt = yield* Clock.currentTimeMillis;
      const joined = Array.from({ length: 600 }, add);
      yield* TestClock.adjust(5120 * 2);
      for (const peer of survivors) {
        const first = peer.wire.pings[0]!;
        assert.deepStrictEqual(
          peer.wire.pings,
          first <= 2560
            ? [first, first + 5120, first + 10240]
            : [first, first + 5120],
        );
      }
      for (const peer of joined) {
        const first = peer.wire.pings[0]!;
        assert.isAbove(first, joinedAt);
        assert.isAtMost(first, joinedAt + 5120);
        assert.deepStrictEqual(peer.wire.pings, [first, first + 5120]);
      }
      assert.deepStrictEqual(
        departing.map((peer) => peer.wire.pings.length),
        atClose,
      );
    }).pipe(provide),
);

it.effect(
  "terminates a silent socket one interval after its own unanswered ping",
  () =>
    Effect.gen(function* () {
      const { add, sockets } = yield* fixture;
      const peers = Array.from({ length: 1025 }, add);
      const dead = peers[511]!;
      dead.wire.answer = false;
      yield* Effect.forkScoped(Effect.forever(sockets.ping));
      yield* TestClock.adjust(5120);
      assert.deepStrictEqual(dead.wire.pings, [5120]);
      yield* TestClock.adjust(5119);
      assert.isFalse(dead.wire.destroyed);
      yield* TestClock.adjust(1);
      assert.isTrue(dead.wire.destroyed);
      assert.deepStrictEqual(dead.wire.pings, [5120]);
      assert.isFalse(peers[0]!.wire.destroyed);
    }).pipe(provide),
);

it.effect(
  "caps all slices at 30 writes at 15,000 sockets and stops with its scope",
  () =>
    Effect.gen(function* () {
      const { add, sockets } = yield* fixture;
      const peers = Array.from({ length: 15000 }, add);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.forkScoped(Effect.forever(sockets.ping));
          yield* TestClock.adjust(5120);
        }),
      );
      const byTick = new Map<number, number>();
      for (const peer of peers) {
        assert.lengthOf(peer.wire.pings, 1);
        const at = peer.wire.pings[0]!;
        byTick.set(at, (byTick.get(at) ?? 0) + 1);
      }
      assert.strictEqual(byTick.size, 512);
      assert.isAtMost(Math.max(...byTick.values()), 30);
      yield* TestClock.adjust(5120);
      assert.strictEqual(
        peers.reduce((n, peer) => n + peer.wire.pings.length, 0),
        15000,
      );
    }).pipe(provide),
);
