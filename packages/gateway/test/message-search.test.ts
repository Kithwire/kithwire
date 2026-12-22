import { OutboxWake } from "../src/fanout/outbox-wake";
import { randomUUID } from "node:crypto";
import { assert, layer } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import { Effect, Layer } from "effect";
import { Statement } from "effect/sql";
import { GatewayConfig } from "../src/config";
import { MessageRepository } from "../src/db/messages";
import { postgresClientLayer } from "../src/db/postgres-client";
import { Metrics } from "../src/observability/metrics";
import { createFixturePool } from "./helpers/database";
import { testConfig } from "./helpers/gateway";
import { makeStatementProbe } from "./helpers/statement-probe";

const SEARCH = "MessageRepository.search";
const HISTORY = 4000;
const RARE = "zebracorn";
const RARE_EVERY = 1500;

interface PlanNode {
  readonly "Node Type": string;
  readonly "Index Name"?: string;
  readonly "Rows Removed by Filter"?: number;
  readonly "Rows Removed by Index Recheck"?: number;
  readonly Plans?: ReadonlyArray<PlanNode>;
}

const nodes = (node: PlanNode): ReadonlyArray<PlanNode> => [
  node,
  ...(node.Plans ?? []).flatMap(nodes),
];

const probe = makeStatementProbe();
// One pooled connection, so consecutive statements share a session.
const messages = MessageRepository.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(postgresClientLayer, Metrics.layer, OutboxWake.layer),
  ),
  Layer.provideMerge(
    Layer.succeed(Statement.CurrentTransformer, probe.transformer),
  ),
  Layer.provide(GatewayConfig.layer(testConfig({ dbReadPoolMax: 1 }))),
  Layer.orDie,
);

const usingPool = <A>(
  run: (pool: ReturnType<typeof createFixturePool>) => Promise<A>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(createFixturePool),
    (pool) => Effect.promise(() => run(pool)),
    (pool) => Effect.promise(() => pool.end()),
  );

// Two channels of HISTORY messages each over a vocabulary of 200 words; every
// RARE_EVERY-th message of each also says RARE. Vacuumed and analyzed, as
// autovacuum keeps a live table: VACUUM moves GIN's pending list (where fresh
// inserts wait) into the index and records the statistics its cost estimate
// reads, so the plan is the one Postgres chooses for real data, every run.
const seedChannels = usingPool(async (pool) => {
  const channels = [randomUUID(), randomUUID()];
  for (const channel of channels) {
    await pool.query(
      "INSERT INTO channels (id, application_id, type) VALUES ($1, 'default', 'search-plan')",
      [channel],
    );
    await pool.query(
      `INSERT INTO messages (channel_id, sender_id, content, client_msg_id)
       SELECT $1, 'searcher',
              'word' || (n % 200) || ' word' || (n * 7 % 200) || CASE WHEN n % $2 = 0 THEN ' ${RARE}' ELSE '' END,
              gen_random_uuid()
       FROM generate_series(1, $3) AS n`,
      [channel, RARE_EVERY, HISTORY],
    );
  }
  await pool.query("VACUUM ANALYZE messages");
  return channels;
});

const explain = (sql: string, params: ReadonlyArray<unknown>) =>
  usingPool(async (pool) => {
    const result = await pool.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, [
      ...params,
    ]);
    return result.rows[0]["QUERY PLAN"][0].Plan as PlanNode;
  });

// Found by the load baseline (docs/performance/2026-10-baseline.md, slowest
// statement 5): the search filtered by a channel index and recomputed
// to_tsvector for every message of the channel's history.
layer(messages)("message search", (it) => {
  it.effect(
    "finds a channel's matches through the (channel_id, search_vector) index alone",
    () =>
      Effect.gen(function* () {
        const [channel] = yield* seedChannels;
        const found = yield* (yield* MessageRepository).search(
          channel!,
          RARE,
          50,
        );
        assert.deepStrictEqual(
          found.map((message) => message.content?.endsWith(RARE)),
          [true, true],
        );

        const [sql, params] = probe.compiledFor(SEARCH) ?? ["", []];
        const plan = nodes(yield* explain(sql, params));
        assert.deepStrictEqual(
          plan.flatMap((node) => node["Index Name"] ?? []),
          ["idx_messages_search"],
        );
        assert.isFalse(plan.some((node) => node["Node Type"] === "Seq Scan"));
        assert.strictEqual(
          plan.reduce(
            (sum, node) =>
              sum +
              (node["Rows Removed by Filter"] ?? 0) +
              (node["Rows Removed by Index Recheck"] ?? 0),
            0,
          ),
          0,
        );
      }),
    30_000,
  );

  it.effect(
    "bounds only its own statements: the session keeps its default timeout",
    () =>
      Effect.gen(function* () {
        const sql = yield* PgClient.PgClient;
        yield* (yield* MessageRepository).search(randomUUID(), "anything", 1);
        // reset_val is what the session had before any SET.
        const [timeout] = yield* sql<{
          setting: string;
          reset_val: string;
        }>`SELECT setting, reset_val FROM pg_settings WHERE name = 'statement_timeout'`;
        assert.strictEqual(timeout?.setting, timeout?.reset_val);
      }),
  );
});
