import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

const MESSAGES_PER_USER = 3;
let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway({
    rateLimitMessagesPerUserPerMin: MESSAGES_PER_USER,
  });
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 10000);

const post = async (token: string, channelId: string) =>
  fetch(`${gateway.httpUrl}/channels/${channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ client_msg_id: randomUUID(), content: "hello" }),
  });

describe("POST /channels/:id/messages", () => {
  it("answers 429 once the sender's message bucket is spent", async () => {
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "rest-burst", role: "member" },
    ]);
    const token = await generateTestJWT("rest-burst");
    for (let i = 0; i < MESSAGES_PER_USER; i++)
      expect((await post(token, channel.id)).status).toBe(201);

    const refused = await post(token, channel.id);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "Rate limit exceeded" });
  });

  it("shares the bucket with message.send over the WebSocket", async () => {
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "rest-and-ws", role: "member" },
    ]);
    const token = await generateTestJWT("rest-and-ws");
    for (let i = 0; i < MESSAGES_PER_USER; i++)
      expect((await post(token, channel.id)).status).toBe(201);

    const ws = await createTestClient(gateway.wsUrl, token);
    await waitForMessage(ws, "connection.established");
    sendFrame(ws, {
      type: "message.send",
      ref: "after-rest",
      channel_id: channel.id,
      client_msg_id: randomUUID(),
      content: "one too many",
    });
    expect(await waitForMessage(ws, "error")).toMatchObject({
      ref: "after-rest",
      code: 4029,
    });
  });
});
