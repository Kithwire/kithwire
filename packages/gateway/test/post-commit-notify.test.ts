import { messageTopic } from "../src/fanout/notify-topics";
import { randomUUID } from "node:crypto";
import { Effect, Layer } from "effect";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { GatewayConfig } from "../src/config";
import { notifyClientLayer } from "../src/db/postgres-client";
import { makeOutboxDispatch } from "../src/fanout/message-outbox";
import { Metrics } from "../src/observability/metrics";
import { PushWake } from "../src/push/wake";
import { WebhookWake } from "../src/webhooks/wake";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, testConfig } from "./helpers/gateway";

const pool = createFixturePool();
const channelId = randomUUID();
const applicationId = `outbox-${randomUUID()}`;
const senderId = "outbox-sender";
const notifications: string[] = [];
const listener = await pool.connect();
listener.on("notification", (message) => {
  if (message.channel === messageTopic(channelId))
    notifications.push(message.payload!);
});
const settleNotifications = () =>
  new Promise<void>((resolve, reject) => {
    const marker = randomUUID();
    const timer = setTimeout(
      () => reject(new Error("notification barrier timed out")),
      2000,
    );
    const receive = (message: { channel: string; payload?: string }) => {
      if (message.channel !== "outbox_barrier" || message.payload !== marker)
        return;
      clearTimeout(timer);
      listener.off("notification", receive);
      resolve();
    };
    listener.on("notification", receive);
    pool.query("SELECT pg_notify('outbox_barrier',$1)", [marker]).catch(reject);
  });
beforeEach(async () => {
  await settleNotifications();
  notifications.length = 0;
});
const dispatchLayer = Layer.mergeAll(
  notifyClientLayer,
  Metrics.layer,
  PushWake.layer,
  WebhookWake.layer,
).pipe(Layer.provide(GatewayConfig.layer(testConfig())));
const dispatch = () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        return yield* (yield* makeOutboxDispatch)();
      }),
    ).pipe(Effect.provide(dispatchLayer)),
  );

const insert = async (client = pool, content = "durable") => {
  const result = await client.query(
    "INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id) VALUES ($1,$2,'text',$3,$4) RETURNING id",
    [channelId, senderId, content, randomUUID()],
  );
  return Number(result.rows[0].id);
};
const pending = async () =>
  (
    await pool.query("SELECT message_id FROM message_outbox ORDER BY id")
  ).rows.map((row) => Number(row.message_id));

beforeAll(async () => {
  await resetDatabase();
  await listener.query(`LISTEN "${messageTopic(channelId)}"`);
  await listener.query("LISTEN outbox_barrier");
  await pool.query(
    "INSERT INTO applications(id,name) VALUES($1,'Outbox test')",
    [applicationId],
  );
  await pool.query("INSERT INTO users(application_id,id) VALUES($1,$2)", [
    applicationId,
    senderId,
  ]);
  await pool.query(
    "INSERT INTO channels(id,application_id,type) VALUES($1,$2,'test')",
    [channelId, applicationId],
  );
});
afterAll(async () => {
  await pool.query("DELETE FROM messages WHERE channel_id=$1", [channelId]);
  await pool.query("DELETE FROM channels WHERE id=$1", [channelId]);
  await pool.query("DELETE FROM users WHERE application_id=$1", [
    applicationId,
  ]);
  await pool.query("DELETE FROM applications WHERE id=$1", [applicationId]);
  listener.release();
  await pool.end();
});

it("retains a commit after the writer exits, and a different gateway drains it exactly once", async () => {
  const id = await insert();
  expect(await pending()).toEqual([id]);
  expect(await dispatch()).toBe(1);
  expect(await dispatch()).toBe(0);
  await settleNotifications();
  expect(notifications).toHaveLength(1);
  expect(await pending()).toEqual([]);
});

it("does not advance a watermark past a late commit, or announce a rollback", async () => {
  const late = await pool.connect();
  try {
    await late.query("BEGIN");
    const result = await late.query(
      "INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id) VALUES($1,$2,'text','late',$3) RETURNING id",
      [channelId, senderId, randomUUID()],
    );
    const newer = await insert();
    expect(await pending()).toEqual([newer]);
    expect(await dispatch()).toBe(1);
    await late.query("COMMIT");
    expect(await pending()).toEqual([Number(result.rows[0].id)]);
    expect(await dispatch()).toBe(1);
    await late.query("BEGIN");
    await late.query("UPDATE messages SET content='rolled back' WHERE id=$1", [
      newer,
    ]);
    await late.query("ROLLBACK");
    expect(await pending()).toEqual([]);
  } finally {
    await late.query("ROLLBACK");
    late.release();
  }
});

it("retains the batch when a real PostgreSQL transaction fails after pg_notify", async () => {
  const id = await insert();
  await pool.query(
    "CREATE FUNCTION fail_outbox_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected outbox deletion failure'; END $$",
  );
  await pool.query(
    "CREATE CONSTRAINT TRIGGER fail_outbox_delete AFTER DELETE ON message_outbox DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_outbox_delete()",
  );
  try {
    await expect(dispatch()).rejects.toThrow();
    await settleNotifications();
    expect(notifications).toEqual([]);
    expect(await pending()).toEqual([id]);
  } finally {
    await pool.query("DROP TRIGGER fail_outbox_delete ON message_outbox");
    await pool.query("DROP FUNCTION fail_outbox_delete()");
  }
  expect(await dispatch()).toBe(1);
  expect(await pending()).toEqual([]);
});

it("captures edits, Card Action metadata, and deletion independently of sender retries", async () => {
  const id = await insert();
  await pool.query("UPDATE messages SET content='edited' WHERE id=$1", [id]);
  await pool.query("UPDATE messages SET metadata=$2 WHERE id=$1", [
    id,
    { _actions: [{ action_id: "accept" }] },
  ]);
  await pool.query("UPDATE messages SET is_deleted=true WHERE id=$1", [id]);
  const events = await pool.query(
    "SELECT event,row_data FROM message_outbox ORDER BY id",
  );
  expect(events.rows.map((row) => row.event)).toEqual([
    "inserted",
    "updated",
    "updated",
    "deleted",
  ]);
  expect(events.rows[2].row_data.metadata._actions).toHaveLength(1);
  expect(await dispatch()).toBe(4);
});

it("competing dispatchers cannot announce the same outbox record", async () => {
  await Promise.all(Array.from({ length: 20 }, () => insert()));
  const counts = await Promise.all([dispatch(), dispatch()]);
  expect(counts.reduce((sum, count) => sum + count, 0)).toBe(20);
  await settleNotifications();
  expect(notifications).toHaveLength(20);
  expect(await pending()).toEqual([]);
});

it("a gateway restart recovers commits without any sender retry", async () => {
  await insert();
  const gateway = await startTestGateway();
  try {
    await expect.poll(pending).toEqual([]);
  } finally {
    await gateway.stop();
  }
});

it("bounds a blocked announcement and leaves it retryable", async () => {
  const id = await insert();
  const blocker = await pool.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("LOCK TABLE message_outbox IN SHARE MODE");
    await expect(dispatch()).rejects.toThrow();
    expect(await pending()).toEqual([id]);
    await settleNotifications();
    expect(notifications).toEqual([]);
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  expect(await dispatch()).toBe(1);
}, 5000);

it("recovers a connection lost during announcement without losing the committed message", async () => {
  const id = await insert();
  await pool.query(
    "CREATE FUNCTION disconnect_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN OLD; END $$",
  );
  await pool.query(
    "CREATE TRIGGER disconnect_outbox BEFORE DELETE ON message_outbox FOR EACH ROW EXECUTE FUNCTION disconnect_outbox()",
  );
  try {
    await expect(dispatch()).rejects.toThrow();
    expect(await pending()).toEqual([id]);
    expect(
      (await pool.query("SELECT content FROM messages WHERE id=$1", [id]))
        .rows[0].content,
    ).toBe("durable");
  } finally {
    await pool.query("DROP TRIGGER disconnect_outbox ON message_outbox");
    await pool.query("DROP FUNCTION disconnect_outbox()");
  }
  expect(await dispatch()).toBe(1);
  await settleNotifications();
  expect(notifications).toHaveLength(1);
});

it("claims past a full locked batch without building those workers' payloads", async () => {
  const ids: number[] = [];
  for (let index = 0; index < 100; index++) ids.push(await insert());
  const blocker = await pool.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query(
      "SELECT id FROM message_outbox WHERE message_id = ANY($1::bigint[]) FOR UPDATE",
      [ids],
    );
    const available = await insert();
    expect(await dispatch()).toBe(1);
    await settleNotifications();
    expect(notifications.map((payload) => JSON.parse(payload).id)).toEqual([
      available,
    ]);
    expect(await pending()).toEqual(ids);
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  expect(await dispatch()).toBe(100);
});
