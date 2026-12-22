import { assert, it } from "@effect/vitest";
import { Effect, Layer, Logger, Queue } from "effect";
import { GatewayConfig } from "../src/config";
import { PgListener } from "../src/db/pg-listener";
import { GATEWAY_OPTION_DEFAULTS } from "../src/gateway";
import { Metrics } from "../src/observability/metrics";
import { createFixturePool, DATABASE_URL } from "./helpers/database";
import { gaugeValue } from "./helpers/metrics";
import { testConfig } from "./helpers/gateway";

it.live(
  "counts every recovered lane even when reconnect signals coalesce",
  () =>
    Effect.gen(function* () {
      const completed = yield* Queue.unbounded<void>();
      const logger = Logger.layer([
        Logger.make(({ message }) => {
          if (String(message) === "Postgres listener reconnected")
            Queue.offerUnsafe(completed, undefined);
        }),
      ]);
      const applicationName = `reconnect-metrics-${crypto.randomUUID()}`;
      const url = new URL(DATABASE_URL);
      url.searchParams.set("application_name", applicationName);
      const pool = yield* Effect.acquireRelease(
        Effect.sync(createFixturePool),
        (pool) => Effect.promise(() => pool.end()),
      );
      yield* Effect.gen(function* () {
        const listener = yield* PgListener;
        const metrics = yield* Metrics;
        // Leave the one-slot reconnect feed unread across both rounds. Its
        // coalesced invalidation signal must not determine the event count.
        yield* listener.openFeed();
        assert.strictEqual(
          yield* gaugeValue(metrics, "kithwire_listener_topics"),
          260,
        );
        for (const round of [1, 2]) {
          const terminated = yield* Effect.promise(() =>
            pool.query(
              "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1 AND datname = current_database()",
              [applicationName],
            ),
          );
          assert.strictEqual(terminated.rowCount, 4);
          yield* Effect.gen(function* () {
            while (
              (yield* gaugeValue(metrics, "kithwire_listener_topics")) !== 0
            )
              yield* Effect.sleep("1 millis");
          }).pipe(Effect.timeout("2 seconds"));
          for (let lane = 0; lane < 4; lane++)
            yield* Queue.take(completed).pipe(Effect.timeout("10 seconds"));
          const counter = yield* Effect.promise(() =>
            metrics.listenerReconnects.get(),
          );
          assert.strictEqual(counter.values[0]?.value, round * 4);
          assert.strictEqual(
            yield* gaugeValue(metrics, "kithwire_listener_topics"),
            260,
          );
        }
      }).pipe(
        Effect.provide(
          PgListener.layer({
            ...GATEWAY_OPTION_DEFAULTS.listenerProbe,
            intervalMs: 1000,
            timeoutMs: 1000,
            hardTimeoutMs: 20_000,
          }).pipe(
            Layer.provide(
              GatewayConfig.layer(
                testConfig({
                  databaseUrl: url.toString(),
                  listenerConnections: 4,
                }),
              ),
            ),
            Layer.provideMerge(Metrics.layer),
            Layer.provide(logger),
          ),
        ),
      );
    }),
);
