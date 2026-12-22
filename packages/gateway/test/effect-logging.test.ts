import { fixtureBody } from "./helpers/fixture-body";
import { afterAll, beforeAll, expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

const USER_ID = "effect-log-user";

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 15000);

it("writes a refused frame logged by an Effect service to the gateway's log", async () => {
  const token = await generateTestJWT(USER_ID);
  const created = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: await fixtureBody({
      type: "test",
      participants: [{ user_id: USER_ID, role: "member" }],
    }),
  });
  const { id: channelId } = (await created.json()) as { id: string };
  const ws = await createTestClient(gateway.wsUrl, token);
  await waitForMessage(ws, "connection.established");

  sendFrame(ws, {
    type: "message.update",
    ref: "refused-edit",
    channel_id: channelId,
    message_id: 999999999,
    content: "missing",
  });
  await waitForMessage(ws, "error");
  const warning = gateway.logs.find((entry) => entry["message"] === "rejected");
  expect(warning).toMatchObject({
    level: "WARN",
    userId: USER_ID,
    annotations: expect.objectContaining({
      code: 4004,
      reason: "Message not found",
    }),
  });
});
