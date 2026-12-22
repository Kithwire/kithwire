import { messageTopic, topicsForLane } from "../src/fanout/notify-topics";
import { Effect, Redacted } from "effect";
import { afterAll, beforeEach, expect, it } from "vitest";
import {
  checkpointQuery,
  decodeCheckpoint,
  type ListenerCheckpoint,
} from "../src/db/listener-checkpoint";
import { listenerGapQuery, messageGapRecovery } from "../src/db/listener-gap";
import {
  closeSession,
  openSession,
  subscribeTopic,
} from "../src/db/listener-session";
import { Metrics } from "../src/observability/metrics";
import {
  createFixturePool,
  DATABASE_URL,
  resetDatabase,
} from "./helpers/database";
import { generateTestJWT } from "./helpers/jwt";
import { dispatchOutbox } from "./helpers/outbox";

const pool = createFixturePool();
const SENDER = "gap-sender";
beforeEach(async () => {
  await resetDatabase();
  await generateTestJWT(SENDER);
});
afterAll(() => pool.end());

async function channels(count: number): Promise<string[]> {
  return (
    await pool.query(
      "INSERT INTO channels(application_id,type) SELECT 'default','gap' FROM generate_series(1,$1) RETURNING id",
      [count],
    )
  ).rows.map((row) => row.id);
}
async function insert(channel: string): Promise<string> {
  return (
    await pool.query(
      "INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id) VALUES($1,$2,'text','before',gen_random_uuid()) RETURNING id",
      [channel, SENDER],
    )
  ).rows[0].id;
}
async function checkpoint(): Promise<ListenerCheckpoint> {
  return Effect.runPromise(
    decodeCheckpoint((await pool.query(checkpointQuery)).rows),
  );
}
function changed(held: string[], before: ListenerCheckpoint | undefined) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* openSession(
          { url: Redacted.make(DATABASE_URL) },
          { intervalMs: 60_000, timeoutMs: 2000, hardTimeoutMs: 20_000 },
        );
        yield* Effect.addFinalizer(() => closeSession(session));
        for (const topic of new Set(held.map(messageTopic)))
          yield* subscribeTopic(session, () => Effect.void, topic);
        return yield* messageGapRecovery(
          session,
          held.map(messageTopic),
          before,
        );
      }),
    ).pipe(Effect.provide(Metrics.layer)),
  );
}

it.each([
  ["edit", "UPDATE messages SET content='edited' WHERE id=$1"],
  [
    "card action",
    'UPDATE messages SET metadata=\'{"_actions":[{"action":"accept"}]}\' WHERE id=$1',
  ],
  ["delete", "UPDATE messages SET is_deleted=true WHERE id=$1"],
])(
  "finds a dispatched %s among 500 held channels after its outbox row is gone",
  async (_kind, mutation) => {
    const held = await channels(500);
    const channel = held[0]!;
    const id = await insert(channel);
    await dispatchOutbox();
    await pool.query(
      "UPDATE channel_dispatch_watermarks SET dispatched_at=clock_timestamp()-interval '1 hour', dispatch_xid='0'::xid8",
    );
    const before = await checkpoint();
    expect((await changed(held, before)).channels.size).toBe(0);
    await pool.query(mutation, [id]);
    await dispatchOutbox();
    expect(
      Number(
        (await pool.query("SELECT count(*) FROM message_outbox")).rows[0].count,
      ),
    ).toBe(0);
    expect([...(await changed(held, before)).channels]).toEqual([channel]);
  },
);

it("includes pending intent and a pre-gap message dispatched during the gap", async () => {
  const [pending, dispatched, quiet] = await channels(3);
  await insert(dispatched!);
  const before = await checkpoint();
  await dispatchOutbox();
  await insert(pending!);
  expect(
    (await changed([pending!, dispatched!, quiet!], before)).channels,
  ).toEqual(new Set([pending, dispatched]));
});

it("includes a dispatch transaction that predates the checkpoint and commits after it", async () => {
  const [channel] = await channels(1);
  await insert(channel!);
  const transaction = await pool.connect();
  try {
    await transaction.query("BEGIN");
    await transaction.query("DELETE FROM message_outbox");
    // Make time alone prove the wrong answer: xmin must retain this writer.
    await transaction.query(
      "UPDATE channel_dispatch_watermarks SET dispatched_at=clock_timestamp()-interval '1 hour'",
    );
    const before = await checkpoint();
    await transaction.query("COMMIT");
    expect([...(await changed([channel!], before)).channels]).toEqual([
      channel,
    ]);
  } finally {
    await transaction.query("ROLLBACK");
    transaction.release();
  }
});

it("resyncs the affected lane shards if the durable gap evidence cannot be read", async () => {
  const held = await channels(3);
  const before = await checkpoint();
  await pool.query(
    "ALTER TABLE channel_dispatch_watermarks RENAME TO unavailable_dispatch_watermarks",
  );
  try {
    expect((await changed(held, before)).topics).toEqual(
      new Set(held.map(messageTopic)),
    );
  } finally {
    await pool.query(
      "ALTER TABLE unavailable_dispatch_watermarks RENAME TO channel_dispatch_watermarks",
    );
  }
});

it("resyncs conservatively when the first checkpoint never answered", async () => {
  const held = await channels(3);
  expect((await changed(held, undefined)).topics).toEqual(
    new Set(held.map(messageTopic)),
  );
});

it("indexes both selective gap predicates before filtering lane shards", async () => {
  const transaction = await pool.connect();
  try {
    await transaction.query("BEGIN");
    await transaction.query(
      "INSERT INTO channels(application_id,type) SELECT 'default','gap-plan' FROM generate_series(1,50000)",
    );
    await transaction.query(
      "INSERT INTO channel_dispatch_watermarks SELECT id, '2000-01-01'::timestamptz, '1'::xid8 FROM channels",
    );
    await transaction.query("ANALYZE channel_dispatch_watermarks");
    // One row qualifies only by clock, another only by xid: neither arm may
    // be discarded, even if its transaction began long before the checkpoint.
    const topics = topicsForLane(3, 4);
    const ids = (
      await transaction.query(
        "SELECT channel_id FROM channel_dispatch_watermarks WHERE message_notify_topic(channel_id) = ANY($1::text[]) LIMIT 2",
        [topics],
      )
    ).rows;
    await transaction.query(
      "UPDATE channel_dispatch_watermarks SET dispatched_at = '2026-10-08' WHERE channel_id=$1",
      [ids[0].channel_id],
    );
    await transaction.query(
      "UPDATE channel_dispatch_watermarks SET dispatch_xid = '100'::xid8 WHERE channel_id=$1",
      [ids[1].channel_id],
    );
    const args = [topics, "2026-10-07", "100"];
    const plan = JSON.stringify(
      (
        await transaction.query(
          `EXPLAIN (FORMAT JSON) ${listenerGapQuery}`,
          args,
        )
      ).rows,
    );
    expect(plan).toContain("BitmapOr");
    expect(plan).toContain("channel_dispatch_watermarks_time_idx");
    expect(plan).toContain("channel_dispatch_watermarks_xid_idx");
    expect(
      (await transaction.query(listenerGapQuery, args)).rows
        .map((row) => row.channel_id)
        .sort(),
    ).toEqual(ids.map((row) => row.channel_id).sort());
  } finally {
    await transaction.query("ROLLBACK");
    transaction.release();
  }
});
