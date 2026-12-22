import { messageTopic } from "../src/fanout/notify-topics";
import { fixtureBody } from "./helpers/fixture-body";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createTestClient, waitForMessage } from "./helpers/ws-client";

const MEMBER = "notifier-member";
const SKIPPED_PAYLOAD = /does not match its schema/;

let gateway: TestGateway;
let pool: pg.Pool;
let channelId: string;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  gateway = await startTestGateway();
  const created = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await generateTestJWT(MEMBER)}`,
      "Content-Type": "application/json",
    },
    body: await fixtureBody({
      type: "notifier",
      participants: [{ user_id: MEMBER, role: "member" }],
    }),
  });
  channelId = ((await created.json()) as { id: string }).id;
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

const notify = (channel: string, payload: string) =>
  pool.query("SELECT pg_notify($1, $2)", [channel, payload]);

const skippedPayloadWarnings = (channel: string) =>
  gateway.logs.filter(
    (entry) =>
      entry["level"] === "WARN" &&
      SKIPPED_PAYLOAD.test(String(entry["message"])) &&
      (entry["annotations"] as { channel?: string } | undefined)?.channel ===
        channel,
  );

it("logs a warning for a NOTIFY payload it cannot decode and keeps delivering", async () => {
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(MEMBER),
  );
  await waitForMessage(ws, "connection.established");
  const messageChannel = messageTopic(channelId);
  const membershipChannel = "kithwire_membership";

  await notify(messageChannel, "not json");
  await notify(messageChannel, JSON.stringify({ id: "not a number" }));
  await notify(
    membershipChannel,
    JSON.stringify({ channel_id: channelId, action: "exploded" }),
  );
  await pool.query(
    `INSERT INTO messages(channel_id, sender_id, type, content, client_msg_id)
     VALUES ($1, $2, 'text', 'after the bad payloads', gen_random_uuid())`,
    [channelId, MEMBER],
  );

  const delivered = await waitForMessage(ws, "message.new");
  expect(delivered["content"]).toBe("after the bad payloads");
  await expect
    .poll(() => skippedPayloadWarnings(messageChannel).length)
    .toBe(2);
  await expect
    .poll(() => skippedPayloadWarnings(membershipChannel).length)
    .toBe(1);
});

it("drops irrelevant channels before full decoding and continues local delivery", async () => {
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(MEMBER),
  );
  await waitForMessage(ws, "connection.established");
  const topic = messageTopic(channelId);
  const warnings = skippedPayloadWarnings(topic).length;
  const absent = channelId.slice(0, 2) + crypto.randomUUID().slice(2);
  await notify(
    topic,
    JSON.stringify({ channel_id: absent, id: "invalid full message" }),
  );
  await pool.query(
    "INSERT INTO messages(channel_id,sender_id,content,client_msg_id) VALUES($1,$2,'local after irrelevant',gen_random_uuid())",
    [channelId, MEMBER],
  );
  expect(await waitForMessage(ws, "message.new")).toMatchObject({
    content: "local after irrelevant",
  });
  expect(skippedPayloadWarnings(topic).length).toBe(warnings);
});
