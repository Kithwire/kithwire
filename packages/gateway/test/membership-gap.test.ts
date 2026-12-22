import { Effect, Redacted } from "effect";
import type pg from "pg";
import { afterAll, beforeEach, expect, it } from "vitest";
import {
  checkpointQuery,
  decodeCheckpoint,
  type ListenerCheckpoint,
} from "../src/db/listener-checkpoint";
import { MEMBERSHIP_RECOVERY_LIMIT } from "../src/db/listener-feeds";
import { closeSession, openSession } from "../src/db/listener-session";
import {
  membershipGapQuery,
  membershipGapRecovery,
} from "../src/db/membership-gap";
import { MEMBERSHIP_TOPIC } from "../src/fanout/notify-topics";
import { Metrics } from "../src/observability/metrics";
import {
  createFixturePool,
  DATABASE_URL,
  resetDatabase,
} from "./helpers/database";
import { provisionUsers } from "./helpers/jwt";

const pool = createFixturePool();
const USERS = ["ann", "ben", "cat"];
beforeEach(async () => {
  await resetDatabase();
  await provisionUsers(USERS);
});
afterAll(() => pool.end());

async function channel(members: ReadonlyArray<string> = []): Promise<string> {
  const id = (
    await pool.query(
      "INSERT INTO channels(application_id,type) VALUES('default','gap') RETURNING id",
    )
  ).rows[0].id as string;
  for (const user of members) await join(id, user);
  return id;
}
const join = (channelId: string, user: string) =>
  pool.query(
    `INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default',$2,'member')
     ON CONFLICT (channel_id,user_id) DO UPDATE SET left_at = NULL, joined_at = now()`,
    [channelId, user],
  );
const leave = (channelId: string, user: string) =>
  pool.query(
    "UPDATE channel_participants SET left_at = now() WHERE channel_id = $1 AND user_id = $2",
    [channelId, user],
  );
// Writes the marks themselves: migration 021's trigger would restamp them.
async function unmarked(
  client: { query: typeof pool.query },
  text: string,
  values: ReadonlyArray<unknown> = [],
) {
  await client.query("SAVEPOINT unmarked");
  await client.query("SET LOCAL session_replication_role = replica");
  await client.query(text, [...values]);
  await client.query("RELEASE SAVEPOINT unmarked");
}
async function inTransaction(run: (client: pg.PoolClient) => Promise<void>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await run(client);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
}
// Marks every existing membership as changed long ago, by a finished writer.
const age = (where = "true", values: ReadonlyArray<unknown> = []) =>
  inTransaction((client) =>
    unmarked(
      client,
      `UPDATE channel_participants SET changed_at = clock_timestamp() - interval '1 hour', change_xid = 1 WHERE ${where}`,
      values,
    ),
  );

async function checkpoint(): Promise<ListenerCheckpoint> {
  return Effect.runPromise(
    decodeCheckpoint((await pool.query(checkpointQuery)).rows),
  );
}

function missed(before: ListenerCheckpoint | undefined) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* openSession(
          { url: Redacted.make(DATABASE_URL) },
          { intervalMs: 60_000, timeoutMs: 2000, hardTimeoutMs: 20_000 },
        );
        yield* Effect.addFinalizer(() => closeSession(session));
        return yield* membershipGapRecovery(session, before);
      }),
    ).pipe(Effect.provide(Metrics.layer)),
  );
}

const pairs = async (before: ListenerCheckpoint | undefined) => {
  const result = await missed(before);
  expect(result.topics).toEqual(new Set());
  return result.memberships
    .map(({ channelId, userId }) => `${channelId}/${userId}`)
    .sort();
};

const everySocket = { topics: new Set([MEMBERSHIP_TOPIC]), memberships: [] };

it("finds the joins, departures, rejoins and updates since the checkpoint, and nothing older", async () => {
  const [quiet, joined, left, rejoined, updated] = await Promise.all([
    channel(["ann"]),
    channel(),
    channel(["ann", "ben"]),
    channel(["cat"]),
    channel(["ann"]),
  ]);
  await age();
  const before = await checkpoint();
  expect(await pairs(before)).toEqual([]);
  await join(joined, "ann");
  await leave(left, "ben");
  await leave(rejoined, "cat");
  await join(rejoined, "cat");
  await pool.query(
    "UPDATE channel_participants SET role = 'host' WHERE channel_id = $1",
    [updated],
  );
  expect(await pairs(before)).toEqual(
    [
      `${joined}/ann`,
      `${left}/ben`,
      `${rejoined}/cat`,
      `${updated}/ann`,
    ].sort(),
  );
  expect(await pairs(before)).not.toContain(`${quiet}/ann`);
  expect((await missed(before)).memberships).toContainEqual({
    applicationId: "default",
    channelId: joined,
    userId: "ann",
  });
});

it("includes a change whose transaction predates the checkpoint and commits after it", async () => {
  const target = await channel(["ann"]);
  await age();
  const transaction = await pool.connect();
  try {
    await transaction.query("BEGIN");
    await transaction.query(
      "UPDATE channel_participants SET left_at = now() WHERE channel_id = $1",
      [target],
    );
    // Make time alone give the wrong answer: xmin must retain this writer.
    await unmarked(
      transaction,
      "UPDATE channel_participants SET changed_at = clock_timestamp() - interval '1 hour' WHERE channel_id = $1",
      [target],
    );
    const before = await checkpoint();
    await transaction.query("COMMIT");
    expect(await pairs(before)).toEqual([`${target}/ann`]);
  } finally {
    transaction.release();
  }
});

it("includes the two-second overlap before the checkpoint", async () => {
  const target = await channel(["ann"]);
  const earlier = await channel(["ann"]);
  await age();
  // Both marks are placed from one checkpoint's database time, so no delay
  // between writing and reading moves either across the overlap's edge.
  const before = await checkpoint();
  await inTransaction((client) =>
    unmarked(
      client,
      `UPDATE channel_participants SET changed_at = $2::timestamptz - CASE
         WHEN channel_id = $1 THEN interval '1.5 seconds' ELSE interval '2.5 seconds' END
       WHERE channel_id IN ($1, $3)`,
      [target, before.databaseTime, earlier],
    ),
  );
  expect(await pairs(before)).toEqual([`${target}/ann`]);
});

it("reconnects every socket after a participant deletion, which leaves no row to read", async () => {
  const target = await channel(["ann", "ben"]);
  await age();
  const before = await checkpoint();
  await pool.query(
    "DELETE FROM channel_participants WHERE channel_id = $1 AND user_id = 'ben'",
    [target],
  );
  expect(await missed(before)).toMatchObject(everySocket);
});

it("reconnects every socket after the participants are truncated", async () => {
  await channel(["ann", "ben"]);
  await age();
  const before = await checkpoint();
  await pool.query("TRUNCATE channel_participants");
  expect(await missed(before)).toMatchObject(everySocket);
});

it("does not count a deletion that finished before the overlap", async () => {
  const target = await channel(["ann", "ben"]);
  await pool.query(
    "DELETE FROM channel_participants WHERE channel_id = $1 AND user_id = 'ben'",
    [target],
  );
  await pool.query(
    "UPDATE membership_deletion_watermark SET deleted_at = clock_timestamp() - interval '1 hour', delete_xid = '1'::xid8",
  );
  await age();
  expect(await pairs(await checkpoint())).toEqual([]);
});

it("reconnects every socket when more memberships changed than one recovery reconciles", async () => {
  const target = await channel();
  const before = await checkpoint();
  // Column defaults mark inserts as the trigger would; skip the NOTIFYs.
  await inTransaction((client) =>
    unmarked(
      client,
      `WITH new_users AS (
         INSERT INTO users(application_id,id,nickname)
         SELECT 'default', 'bulk-' || n, 'bulk' FROM generate_series(1, $2::int) AS n
         RETURNING id)
       INSERT INTO channel_participants(channel_id,application_id,user_id,role)
       SELECT $1, 'default', id, 'member' FROM new_users`,
      [target, MEMBERSHIP_RECOVERY_LIMIT + 1],
    ),
  );
  try {
    expect(await missed(before)).toMatchObject(everySocket);
  } finally {
    // Without the per-row NOTIFYs and foreign-key checks a reset would run.
    await inTransaction(async (client) => {
      await unmarked(
        client,
        "DELETE FROM channel_participants WHERE channel_id = $1",
        [target],
      );
      await client.query("DELETE FROM users WHERE id LIKE 'bulk-%'");
    });
  }
}, 30_000);

it("reconnects every socket when the evidence cannot be read or the checkpoint never answered", async () => {
  await channel(["ann"]);
  const before = await checkpoint();
  expect(await missed(undefined)).toMatchObject(everySocket);
  await pool.query(
    "ALTER TABLE membership_deletion_watermark RENAME TO unavailable_deletion_watermark",
  );
  try {
    expect(await missed(before)).toMatchObject(everySocket);
  } finally {
    await pool.query(
      "ALTER TABLE unavailable_deletion_watermark RENAME TO membership_deletion_watermark",
    );
  }
});

it("indexes both selective gap predicates", async () => {
  const transaction = await pool.connect();
  try {
    await transaction.query("BEGIN");
    const target = (
      await transaction.query(
        "INSERT INTO channels(application_id,type) VALUES('default','gap-plan') RETURNING id",
      )
    ).rows[0].id;
    await transaction.query(
      `INSERT INTO users(application_id,id,nickname)
       SELECT 'default', 'plan-' || n, 'plan' FROM generate_series(1, 50000) AS n`,
    );
    // One row qualifies only by clock, another only by xid.
    await unmarked(
      transaction,
      `INSERT INTO channel_participants(channel_id,application_id,user_id,role,changed_at,change_xid)
       SELECT $1, 'default', 'plan-' || n, 'member',
         CASE n WHEN 1 THEN timestamptz '2026-10-08' ELSE timestamptz '2000-01-01' END,
         CASE n WHEN 2 THEN 100 ELSE 1 END
       FROM generate_series(1, 50000) AS n`,
      [target],
    );
    await transaction.query("ANALYZE channel_participants");
    const args = ["2026-10-07", "100", MEMBERSHIP_RECOVERY_LIMIT + 1];
    const plan = JSON.stringify(
      (
        await transaction.query(
          `EXPLAIN (FORMAT JSON) ${membershipGapQuery}`,
          args,
        )
      ).rows,
    );
    expect(plan).toContain("BitmapOr");
    expect(plan).toContain("channel_participants_changed_at_idx");
    expect(plan).toContain("channel_participants_change_xid_idx");
    const [row] = (await transaction.query(membershipGapQuery, args)).rows;
    expect(
      (JSON.parse(row.changes) as Array<{ user_id: string }>)
        .map((change) => change.user_id)
        .sort(),
    ).toEqual(["plan-1", "plan-2"]);
  } finally {
    await transaction.query("ROLLBACK");
    transaction.release();
  }
});
