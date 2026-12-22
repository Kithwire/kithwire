import { PgTypes } from "@effect/sql-pg";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { Access } from "../src/auth/access";
import { createFixturePool } from "./helpers/database";
import { CHANNEL_READ, deliveryFixture } from "./helpers/delivery-fixture";

const USERS = 2000;
const CHANNELS = 100;
const RECIPIENTS = 100;

interface PlanNode {
  readonly "Relation Name"?: string;
  readonly "Actual Rows": number;
  readonly "Actual Loops": number;
  readonly Plans?: ReadonlyArray<PlanNode>;
}

// How many rows the plan read from the table, over all its scans.
const rowsRead = (node: PlanNode, table: string): number =>
  (node["Relation Name"] === table
    ? node["Actual Rows"] * node["Actual Loops"]
    : 0) +
  (node.Plans ?? []).reduce((sum, child) => sum + rowsRead(child, table), 0);

const explain = (sql: string, params: ReadonlyArray<unknown>) =>
  Effect.acquireUseRelease(
    Effect.sync(createFixturePool),
    (pool) =>
      Effect.promise(async () => {
        const result = await pool.query(
          `EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
          params.map((p) => (PgTypes.isParameter(p) ? p.value : p)),
        );
        return result.rows[0]["QUERY PLAN"][0].Plan as PlanNode;
      }),
    (pool) => Effect.promise(() => pool.end()),
  );

// Found by the load baseline (docs/performance/2026-10-baseline.md): the read
// aggregated every member of every channel a frame named, 200,000 rows for a
// user in 100 channels of 2,000, and took 1.7 s per connect under load.
describe("delivery authorization at scale", () => {
  it.effect(
    "reads only the recipients' memberships of 100 channels of 2,000 members",
    () => {
      const fixture = deliveryFixture(USERS, CHANNELS);
      return Effect.gen(function* () {
        const recipients = fixture.principals.slice(0, RECIPIENTS);
        const result = yield* (yield* Access).delivery(
          recipients,
          fixture.channels.map((c) => c.id),
        );

        assert.strictEqual(result.channels.size, CHANNELS);
        for (const channel of result.channels.values())
          assert.strictEqual(channel.members.size, RECIPIENTS);
        const [sql, params] = fixture.compiledFor(CHANNEL_READ) ?? ["", []];
        const plan = yield* explain(sql, params);
        assert.isAtMost(
          rowsRead(plan, "channel_participants"),
          RECIPIENTS * CHANNELS,
        );
      }).pipe(Effect.provide(fixture.authorization));
    },
    60_000,
  );
});
