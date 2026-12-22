import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
});

const postMessage = async (
  userId: string,
  channelId: string,
  clientMsgId: string,
) =>
  fetch(`${gateway.httpUrl}/channels/${channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await generateTestJWT(userId)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ content: "hello", client_msg_id: clientMsgId }),
  });

const storedCount = async (clientMsgId: string) =>
  (
    await pool.query(
      "SELECT count(*)::int AS count FROM messages WHERE client_msg_id = $1",
      [clientMsgId],
    )
  ).rows[0].count;

describe("client_msg_id", () => {
  it("answers a repeated REST send with 409 naming the stored message", async () => {
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "cmid-rest", role: "member" },
    ]);
    const clientMsgId = crypto.randomUUID();
    const first = await postMessage("cmid-rest", channel.id, clientMsgId);
    expect(first.status).toBe(201);
    const stored = (await first.json()) as { id: number; created_at: string };

    const repeated = await postMessage("cmid-rest", channel.id, clientMsgId);

    expect(repeated.status).toBe(409);
    expect(await repeated.json()).toEqual({
      error: "Duplicate message",
      id: stored.id,
      created_at: stored.created_at,
    });
    expect(await storedCount(clientMsgId)).toBe(1);
  });

  it("does not let another member's send claim an Agent's stream id", async () => {
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "cmid-agent", role: "agent" },
      { user_id: "cmid-viewer", role: "member" },
    ]);
    const streamId = crypto.randomUUID();
    const claimed = await postMessage("cmid-viewer", channel.id, streamId);
    expect(claimed.status).toBe(201);
    const agent = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("cmid-agent"),
    );
    await waitForMessage(agent, "connection.established");

    sendFrame(agent, {
      type: "message.send",
      ref: "final",
      channel_id: channel.id,
      msg_type: "text",
      content: "final answer",
      client_msg_id: streamId,
    });

    const ack = await waitForMessage(agent, "message.ack");
    expect(ack["ref"]).toBe("final");
    expect(await storedCount(streamId)).toBe(2);
  });

  it("still answers a WebSocket retry with 4090 and the stored id", async () => {
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "cmid-retry", role: "member" },
    ]);
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("cmid-retry"),
    );
    await waitForMessage(ws, "connection.established");
    const frame = {
      type: "message.send",
      ref: "once",
      channel_id: channel.id,
      msg_type: "text",
      content: "once",
      client_msg_id: crypto.randomUUID(),
    };
    sendFrame(ws, frame);
    const ack = await waitForMessage(ws, "message.ack");

    sendFrame(ws, { ...frame, ref: "again" });

    const duplicate = await waitForMessage(ws, "error");
    expect(duplicate).toMatchObject({
      ref: "again",
      code: 4090,
      id: Number(ack["id"]),
      created_at: ack["created_at"],
    });
  });
});
