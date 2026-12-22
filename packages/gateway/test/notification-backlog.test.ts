import type { MissedNotifications } from "../src/db/listener-feeds";
import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer, Queue, Stream } from "effect";
import { CONFIG_DEFAULTS, GatewayConfig } from "../src/config";
import { PgListener } from "../src/db/pg-listener";
import { Metrics } from "../src/observability/metrics";
import { createFixturePool } from "./helpers/database";
import { testConfig } from "./helpers/gateway";

const PROBE = { intervalMs: 1000, timeoutMs: 1000, hardTimeoutMs: 20_000 };
const BACKLOG = CONFIG_DEFAULTS.listenerBacklog;
const CHUNK = 1000;
const CHUNKS = (2 * BACKLOG) / CHUNK;
const DELIVERY_DEADLINE = "30 seconds";
// How long "nothing more arrives" is observed for once the burst is drained.
const SILENCE_WINDOW = "500 millis";

const listenerLayer = PgListener.layer(PROBE).pipe(
  Layer.provide(GatewayConfig.layer(testConfig())),
  Layer.provide(Metrics.layer),
);

// The load baseline (docs/performance/2026-10-baseline.md) crashed the gateway
// with a JavaScript heap OOM whenever fan-out fell behind NOTIFY: the
// listener's hub was unbounded, so a lagging feed held every notification
// until the process died.
describe("pg listener backlog", () => {
  it.live(
    "holds at most a backlog for a feed that fell behind and tells it which topics it missed",
    () =>
      Effect.gen(function* () {
        const listener = Context.get(
          yield* Layer.build(listenerLayer),
          PgListener,
        );
        const pool = yield* Effect.acquireRelease(
          Effect.sync(createFixturePool),
          (created) => Effect.promise(() => created.end()),
        );
        const channel = "kithwire_control";

        const lagging = yield* listener.openFeed();
        const live = yield* listener.openFeed();
        const received = yield* Queue.unbounded<string>();
        yield* live.notifications.pipe(
          Stream.runForEach(({ payload }) => Queue.offer(received, payload)),
          Effect.forkScoped,
        );
        const missed = yield* Queue.unbounded<MissedNotifications>();
        yield* lagging.missed.pipe(
          Stream.runForEach((topics) => Queue.offer(missed, topics)),
          Effect.forkScoped,
        );
        const liveMissed = yield* Queue.unbounded<MissedNotifications>();
        yield* live.missed.pipe(
          Stream.runForEach((topics) => Queue.offer(liveMissed, topics)),
          Effect.forkScoped,
        );

        // In chunks the live feed consumes before the next one is sent, so
        // only the feed that never reads falls behind.
        for (let chunk = 0; chunk < CHUNKS; chunk++) {
          yield* Effect.promise(() =>
            pool.query(
              "SELECT pg_notify($1, n::text) FROM generate_series($2::int, $3::int) AS n",
              [channel, chunk * CHUNK + 1, (chunk + 1) * CHUNK],
            ),
          );
          const last = String((chunk + 1) * CHUNK);
          let payload: string;
          do {
            payload = yield* Queue.take(received).pipe(
              Effect.timeout(DELIVERY_DEADLINE),
            );
          } while (payload !== last);
        }
        const told = yield* Queue.take(missed).pipe(
          Effect.timeout(DELIVERY_DEADLINE),
        );

        const held = yield* lagging.notifications.pipe(
          Stream.timeout(SILENCE_WINDOW),
          Stream.runCount,
        );
        assert.strictEqual(held, BACKLOG);
        assert.deepStrictEqual([...told.topics], [channel]);
        assert.strictEqual(yield* Queue.size(liveMissed), 0);
      }),
    60_000,
  );
});
