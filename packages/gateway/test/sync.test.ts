import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { metricValue } from "./helpers/metrics";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 10000);

async function connect(userId: string, to = gateway) {
  const ws = await createTestClient(to.wsUrl, await generateTestJWT(userId));
  await waitForMessage(ws, "connection.established");
  return ws;
}

describe("sync.request", () => {
  it("answers for readable channels and skips foreign and unknown ones", async () => {
    const own = await createChannel(gateway.httpUrl, [
      { user_id: "sync-reader", role: "member" },
    ]);
    const foreign = await createChannel(gateway.httpUrl, [
      { user_id: "sync-stranger", role: "member" },
    ]);
    const ws = await connect("sync-reader");
    sendFrame(ws, {
      type: "message.send",
      ref: "seed",
      channel_id: own.id,
      client_msg_id: randomUUID(),
      content: "missed",
    });
    await waitForMessage(ws, "message.ack");

    sendFrame(ws, {
      type: "sync.request",
      ref: "catch-up",
      channels: [
        { channel_id: foreign.id, last_msg_id: 0 },
        { channel_id: randomUUID(), last_msg_id: 0 },
        { channel_id: own.id, last_msg_id: 0 },
      ],
    });

    const response = await waitForMessage(ws, "sync.response");
    expect(response).toMatchObject({ channel_id: own.id });
    expect(response["messages"]).toMatchObject([{ content: "missed" }]);
  });

  it("reads each sender's profile once, however many messages they sent", async () => {
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "sync-quiet-reader", role: "member" },
      { user_id: "sync-chatty-a", role: "member" },
      { user_id: "sync-chatty-b", role: "member" },
    ]);
    const ws = await connect("sync-quiet-reader");
    const senders = await Promise.all([
      connect("sync-chatty-a"),
      connect("sync-chatty-b"),
    ]);
    const pool = createFixturePool();
    try {
      await pool.query(
        `INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id)
         SELECT $1, CASE WHEN n % 2 = 0 THEN 'sync-chatty-a' ELSE 'sync-chatty-b' END,
                'text', 'message ' || n, gen_random_uuid()
         FROM generate_series(1, 40) AS n`,
        [channel.id],
      );
    } finally {
      await pool.end();
    }
    // Announcements are asynchronous; finish fixture fan-out before measuring
    // sync's reads. No webhook endpoint is configured, so no delivery trails it.
    for (let index = 0; index < 40; index++)
      await waitForMessage(ws, "message.new");
    const before = await metricValue(
      gateway.httpUrl,
      "kithwire_db_query_seconds_count",
    );

    sendFrame(ws, {
      type: "sync.request",
      channels: [{ channel_id: channel.id, last_msg_id: 0 }],
    });
    const response = await waitForMessage(ws, "sync.response");

    expect(response["messages"]).toHaveLength(40);
    const queries =
      (await metricValue(gateway.httpUrl, "kithwire_db_query_seconds_count")) -
      before;
    // Authorization, the batch and its attachments, and two profiles.
    expect(queries).toBeLessThanOrEqual(8);
    for (const sender of senders) sender.close();
  });

  it("refuses a sync past the user's channel budget with 4029 and its ref", async () => {
    const limited = await startTestGateway({
      rateLimitSyncChannelsPerUserPerMin: 1,
    });
    try {
      const channel = await createChannel(limited.httpUrl, [
        { user_id: "sync-budget", role: "member" },
      ]);
      const ws = await connect("sync-budget", limited);
      const cursor = { channel_id: channel.id, last_msg_id: 0 };
      sendFrame(ws, { type: "sync.request", channels: [cursor] });
      await waitForMessage(ws, "sync.response");
      sendFrame(ws, { type: "sync.request", ref: "over", channels: [cursor] });

      expect(await waitForMessage(ws, "error")).toMatchObject({
        ref: "over",
        code: 4029,
      });
    } finally {
      await limited.stop();
    }
  });
});
