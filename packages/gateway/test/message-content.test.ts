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

let gateway: TestGateway;
let channelId: string;
let token: string;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
  channelId = (
    await createChannel(gateway.httpUrl, [
      { user_id: "content-writer", role: "member" },
    ])
  ).id;
  token = await generateTestJWT("content-writer");
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 10000);

const post = (body: Record<string, unknown>) =>
  fetch(`${gateway.httpUrl}/channels/${channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ client_msg_id: randomUUID(), ...body }),
  });

describe("message content", () => {
  it("refuses a text message without content over the WebSocket with 4000", async () => {
    const ws = await createTestClient(gateway.wsUrl, token);
    await waitForMessage(ws, "connection.established");
    sendFrame(ws, {
      type: "message.send",
      ref: "empty-text",
      channel_id: channelId,
      client_msg_id: randomUUID(),
    });
    expect(await waitForMessage(ws, "error")).toMatchObject({
      ref: "empty-text",
      code: 4000,
      message: "Text messages must have content",
    });

    sendFrame(ws, {
      type: "message.send",
      ref: "empty-card",
      channel_id: channelId,
      client_msg_id: randomUUID(),
      msg_type: "custom",
      custom_type: "poll",
    });
    expect(await waitForMessage(ws, "message.ack")).toMatchObject({
      ref: "empty-card",
    });
  });

  it("refuses a text message without content over REST with 400", async () => {
    const refused = await post({ type: "text", content: "" });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: "Text messages must have content",
    });
    expect((await post({ type: "custom", custom_type: "poll" })).status).toBe(
      201,
    );
  });

  // Shrunk from test/fuzz/rest.fuzz.test.ts: the WebSocket acked a message
  // whose attachments it silently dropped, where REST refused them.
  it.each([
    {
      name: "attachments",
      fields: {
        content: "x",
        attachments: [
          {
            storage_key: "k.pdf",
            file_name: "k.pdf",
            mime_type: "application/pdf",
            file_size: 1,
          },
        ],
      },
    },
    { name: "msg_type file", fields: { content: "x", msg_type: "file" } },
  ])(
    "refuses a WebSocket message.send with $name, which REST owns",
    async ({ fields }) => {
      const ws = await createTestClient(gateway.wsUrl, token);
      await waitForMessage(ws, "connection.established");
      sendFrame(ws, {
        type: "message.send",
        ref: "file-over-ws",
        channel_id: channelId,
        client_msg_id: randomUUID(),
        ...fields,
      });
      expect(await waitForMessage(ws, "error")).toMatchObject({
        ref: "file-over-ws",
        code: 4000,
      });
    },
  );
});
