import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import { createTestClient, waitForMessage } from "./helpers/ws-client";

// Shrunk from Schemathesis (a channel PATCH with a NUL in metadata answered
// 500 on the service API, now PATCH /admin/v1/applications/{app}/channels/{id}):
// Postgres stores no NUL character and no lone surrogate, so a write carrying
// one failed in the database. Both transports refuse them at the boundary.
let gateway: TestGateway;
let channelId: string;
let token: string;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
  channelId = (
    await createChannel(gateway.httpUrl, [
      { user_id: "nul-writer", role: "member" },
    ])
  ).id;
  token = await generateTestJWT("nul-writer");
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 10000);

// JSON text, so the escapes reach the gateway as written.
const bodies = [
  ["a NUL in content", `"content":"a\\u0000b"`],
  ["a NUL in metadata", `"content":"x","metadata":{"k":"\\u0000"}`],
  ["a NUL in a metadata key", `"content":"x","metadata":{"\\u0000":1}`],
  ["a lone surrogate in metadata", `"content":"x","metadata":{"k":"\\udc00"}`],
];

describe("text Postgres cannot store", () => {
  it.each(bodies)(
    "is refused over REST with 400: %s",
    async (_name, fields) => {
      const response = await fetch(
        `${gateway.httpUrl}/channels/${channelId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: `{"client_msg_id":"${randomUUID()}",${fields}}`,
        },
      );
      expect(response.status).toBe(400);
    },
  );

  it.each(bodies)(
    "is refused over the WebSocket with 4000: %s",
    async (_name, fields) => {
      const ws = await createTestClient(gateway.wsUrl, token);
      await waitForMessage(ws, "connection.established");
      ws.send(
        `{"type":"message.send","ref":"nul","channel_id":"${channelId}","client_msg_id":"${randomUUID()}",${fields}}`,
      );
      expect(await waitForMessage(ws, "error")).toMatchObject({
        ref: "nul",
        code: 4000,
      });
    },
  );
});
