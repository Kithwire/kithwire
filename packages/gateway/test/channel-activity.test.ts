import { randomUUID } from "node:crypto";
import { Effect, Layer } from "effect";
import { Statement } from "effect/sql";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { GatewayConfig } from "../src/config";
import { notifyClientLayer } from "../src/db/postgres-client";
import { makeOutboxDispatch } from "../src/fanout/message-outbox";
import { Metrics } from "../src/observability/metrics";
import { PushWake } from "../src/push/wake";
import { WebhookWake } from "../src/webhooks/wake";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { testConfig } from "./helpers/gateway";
import { makeStatementProbe } from "./helpers/statement-probe";

// the outbox dispatcher records channel activity inside the one
// statement that claims, deletes and announces a batch. No gateway runs here,
// so this suite's dispatches are the only ones.
const pool = createFixturePool();
const application = `activity-${randomUUID().slice(0, 8)}`;
const sender = "activity-sender";
const probe = makeStatementProbe();

const dispatchLayer = Layer.mergeAll(
  notifyClientLayer,
  Metrics.layer,
  PushWake.layer,
  WebhookWake.layer,
).pipe(Layer.provide(GatewayConfig.layer(testConfig())));

// One dispatch through the probe: how many outbox rows it announced.
const dispatch = () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        return yield* (yield* makeOutboxDispatch)();
      }),
    ).pipe(
      Effect.provideService(Statement.CurrentTransformer, probe.transformer),
      Effect.provide(dispatchLayer),
    ),
  );

const channel = async () => {
  const { rows } = await pool.query(
    "INSERT INTO channels (application_id,type) VALUES ($1,'activity') RETURNING id",
    [application],
  );
  return rows[0].id as string;
};

// A Message inserted as direct SQL would be, created `ago` before now.
const insert = async (channelId: string, ago = "0 seconds") => {
  const { rows } = await pool.query(
    "INSERT INTO messages (channel_id,sender_id,type,content,client_msg_id,created_at) VALUES ($1,$2,'text','hi',$3,NOW() - $4::interval) RETURNING id, created_at",
    [channelId, sender, randomUUID(), ago],
  );
  return rows[0] as { id: number; created_at: Date };
};

const activity = async () =>
  (
    await pool.query(
      "SELECT channel_id, application_id, last_message_at FROM channel_activity WHERE application_id = $1 ORDER BY last_message_at DESC",
      [application],
    )
  ).rows;

beforeAll(async () => {
  await resetDatabase();
  await pool.query(
    "INSERT INTO applications (id,name) VALUES ($1,'Activity')",
    [application],
  );
  await pool.query("INSERT INTO users (application_id,id) VALUES ($1,$2)", [
    application,
    sender,
  ]);
});
beforeEach(async () => {
  while ((await dispatch()) > 0);
  probe.clear();
});
afterAll(async () => {
  await pool.query(
    "DELETE FROM messages WHERE channel_id IN (SELECT id FROM channels WHERE application_id = $1)",
    [application],
  );
  await pool.query("DELETE FROM channels WHERE application_id = $1", [
    application,
  ]);
  await pool.query("DELETE FROM users WHERE application_id = $1", [
    application,
  ]);
  await pool.query("DELETE FROM applications WHERE id = $1", [application]);
  await pool.end();
});

it("records each Channel's newest Message in the batch's one statement", async () => {
  const first = await channel();
  const second = await channel();
  await insert(first, "3 seconds");
  const newest = await insert(first, "1 second");
  await insert(first, "2 seconds");
  const other = await insert(second, "5 seconds");

  expect(await dispatch()).toBe(4);
  // Claim, delete, announce and record activity: one round trip.
  expect(probe.statements).toEqual(["outside a repository"]);
  expect(await activity()).toEqual([
    {
      channel_id: first,
      application_id: application,
      last_message_at: newest.created_at,
    },
    {
      channel_id: second,
      application_id: application,
      last_message_at: other.created_at,
    },
  ]);
});

it("never moves backwards, and counts only Message creation", async () => {
  const id = await channel();
  const latest = await insert(id);
  await dispatch();
  const version = async () =>
    (
      await pool.query(
        "SELECT xmin::text, last_message_at FROM channel_activity WHERE channel_id = $1",
        [id],
      )
    ).rows;
  const recorded = await version();
  expect(recorded).toEqual([
    { xmin: expect.any(String), last_message_at: latest.created_at },
  ]);
  // An older Message committed late, an edit and a deletion: the row is not
  // even rewritten.
  const late = await insert(id, "1 hour");
  await pool.query("UPDATE messages SET content = 'edited' WHERE id = $1", [
    latest.id,
  ]);
  await pool.query("UPDATE messages SET is_deleted = true WHERE id = $1", [
    late.id,
  ]);
  probe.clear();
  expect(await dispatch()).toBe(3);
  expect(probe.statements).toEqual(["outside a repository"]);
  expect(await version()).toEqual(recorded);
  // A newer Message moves it forward.
  const newer = await insert(id);
  await dispatch();
  expect(await version()).toEqual([
    { xmin: expect.any(String), last_message_at: newer.created_at },
  ]);
});

it("disappears with its Channel", async () => {
  const id = await channel();
  await insert(id);
  await dispatch();
  await pool.query("DELETE FROM messages WHERE channel_id = $1", [id]);
  await pool.query("DELETE FROM channels WHERE id = $1", [id]);
  const { rowCount } = await pool.query(
    "SELECT 1 FROM channel_activity WHERE channel_id = $1",
    [id],
  );
  expect(rowCount).toBe(0);
});
