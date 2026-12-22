import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { compileSigningKeys } from "../src/auth/keys";
import {
  generateWebhookSecret,
  sealWebhookSecret,
} from "../src/webhooks/secrets";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { TEST_SIGNING_KEYS } from "./helpers/jwt";
import { dispatchOutbox, expandWebhookEvents } from "./helpers/outbox";
import {
  startWebhookReceiver,
  verifiesSignature,
  type WebhookReceiver,
} from "./helpers/webhook-receiver";

// What a gateway that stops leaves behind is in Postgres, and the next one
// to start delivers it.
const pool = createFixturePool();
const APP = "restart";
const channel = randomUUID();
let hook: WebhookReceiver;
let gateway: TestGateway | undefined;
let secret: string;

beforeAll(async () => {
  await resetDatabase();
  await pool.query("INSERT INTO applications (id,name) VALUES ($1,'Restart')", [
    APP,
  ]);
  for (const user of ["ana", "ben"])
    await pool.query("INSERT INTO users (application_id,id) VALUES ($1,$2)", [
      APP,
      user,
    ]);
  await pool.query(
    "INSERT INTO channels (id,application_id,type) VALUES ($1,$2,'chat')",
    [channel, APP],
  );
  for (const user of ["ana", "ben"])
    await pool.query(
      "INSERT INTO channel_participants (application_id,channel_id,user_id,role) VALUES ($1,$2,$3,'member')",
      [APP, channel, user],
    );
});

afterEach(async () => {
  await gateway?.stop();
  gateway = undefined;
  await hook?.close();
  await pool.query("DELETE FROM webhook_deliveries");
  await pool.query("DELETE FROM webhook_events");
  await pool.query("DELETE FROM webhook_endpoints");
});
afterAll(() => pool.end());

// An endpoint written as the Admin API writes it, with no gateway running.
const endpoint = async () => {
  hook = await startWebhookReceiver();
  const id = randomUUID();
  secret = generateWebhookSecret();
  const sealed = sealWebhookSecret(
    compileSigningKeys(TEST_SIGNING_KEYS),
    id,
    secret,
  );
  await pool.query(
    "INSERT INTO webhook_endpoints (id,application_id,url,events,secret_kid,secret_sealed) VALUES ($1,$2,$3,'{message.new}',$4,$5)",
    [id, APP, hook.url, sealed.kid, sealed.sealed],
  );
  return id;
};

// A Message committed as a gateway commits it: the row and its outbox record.
const commitMessage = async (content: string) =>
  Number(
    (
      await pool.query(
        "INSERT INTO messages (channel_id,sender_id,type,content,client_msg_id) VALUES ($1,'ana','text',$2,$3) RETURNING id",
        [channel, content, randomUUID()],
      )
    ).rows[0].id,
  );

const stored = async () =>
  (
    await pool.query(
      "SELECT status, attempts FROM webhook_deliveries ORDER BY id",
    )
  ).rows;

const recordedEvents = async () =>
  Number(
    (await pool.query("SELECT count(*)::int AS n FROM webhook_events")).rows[0]
      .n,
  );

const delivered = () =>
  vi.waitFor(
    async () =>
      expect(await stored()).toEqual([{ status: "delivered", attempts: 1 }]),
    { timeout: 10_000, interval: 20 },
  );

it("delivers after a restart what was recorded but not yet sent", async () => {
  await endpoint();
  const id = await commitMessage("recorded, then the gateway stopped");
  // The dispatcher ran and the worker turned the event into its delivery;
  // the gateway stopped before anything was sent.
  await dispatchOutbox();
  await expandWebhookEvents();
  expect(await recordedEvents()).toBe(0);
  expect(await stored()).toEqual([{ status: "pending", attempts: 0 }]);
  expect(hook.requests).toHaveLength(0);

  gateway = await startTestGateway();

  await delivered();
  expect(hook.requests).toHaveLength(1);
  const [request] = hook.requests;
  expect(request!.event).toMatchObject({
    type: "message.new",
    application_id: APP,
    data: { message: { id }, offline_user_ids: ["ben"] },
  });
  expect(
    verifiesSignature(
      secret,
      request!.headers["x-kithwire-signature"] as string,
      request!.body,
      Math.floor(Date.now() / 1000),
    ),
  ).toBe(true);
});

it("delivers after a restart an event the dispatcher recorded and no worker had expanded", async () => {
  await endpoint();
  const id = await commitMessage("recorded, never expanded");
  await dispatchOutbox();
  expect(await recordedEvents()).toBe(1);
  expect(await stored()).toEqual([]);

  gateway = await startTestGateway();

  await delivered();
  expect(await recordedEvents()).toBe(0);
  expect(
    hook.requests.map((request) => request.event.data["message"].id),
  ).toEqual([id]);
});

it("records and delivers after a restart a Message committed just before the gateway stopped", async () => {
  await endpoint();
  // Committed, never dispatched: only the outbox knows of it.
  const id = await commitMessage("committed, never dispatched");
  expect(await stored()).toEqual([]);

  gateway = await startTestGateway();

  await delivered();
  expect(
    hook.requests.map((request) => request.event.data["message"].id),
  ).toEqual([id]);
});

it("records the same event when a dispatch a crash lost is done again", async () => {
  await endpoint();
  await commitMessage("dispatched twice");
  const outbox = await pool.query("SELECT * FROM message_outbox");
  expect(outbox.rows).toHaveLength(1);
  // The events recorded so far, expanded or not.
  const eventIds = async () =>
    (
      await pool.query(
        "SELECT event_id FROM webhook_events UNION ALL SELECT event_id FROM webhook_deliveries",
      )
    ).rows.map((row) => row.event_id as string);

  await dispatchOutbox();
  const [first] = await eventIds();
  expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-/);

  // The dispatcher commits asynchronously: a Postgres crash can lose the
  // dispatch whole, leaving the outbox row and no recorded event.
  await pool.query("DELETE FROM webhook_events");
  const [row] = outbox.rows;
  const columns = Object.keys(row);
  await pool.query(
    `INSERT INTO message_outbox (${columns.join(",")}) VALUES (${columns
      .map((_, index) => `$${index + 1}`)
      .join(",")})`,
    columns.map((column) =>
      column === "row_data" ? JSON.stringify(row[column]) : row[column],
    ),
  );
  await dispatchOutbox();

  expect(await eventIds()).toEqual([first]);
  // The id stays the event's through expansion.
  await expandWebhookEvents();
  expect(await eventIds()).toEqual([first]);
  // Another Message is another event.
  await commitMessage("a different message");
  await dispatchOutbox();
  expect(new Set(await eventIds()).size).toBe(2);
});
