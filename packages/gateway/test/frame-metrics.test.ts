import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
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

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 10000);

const frameCount = async (type: string, result: string) => {
  const metrics = await fetch(`${gateway.httpUrl}/metrics`).then((r) =>
    r.text(),
  );
  const sample = metrics.match(
    new RegExp(
      `^kithwire_ws_frames_total\\{type="${type}",result="${result}"\\} (\\d+)`,
      "m",
    ),
  );
  return Number(sample?.[1] ?? 0);
};

it("counts received frames by type and result in kithwire_ws_frames_total", async () => {
  const own = await createChannel(gateway.httpUrl, [
    { user_id: "frame-counter", role: "member" },
  ]);
  const foreign = await createChannel(gateway.httpUrl, [
    { user_id: "frame-stranger", role: "member" },
  ]);
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("frame-counter"),
  );
  await waitForMessage(ws, "connection.established");
  const send = (channelId: string, ref: string) =>
    sendFrame(ws, {
      type: "message.send",
      ref,
      channel_id: channelId,
      client_msg_id: randomUUID(),
      content: "counted",
    });

  ws.send("{not json");
  await waitForMessage(ws, "error");
  send(own.id, "accepted");
  await waitForMessage(ws, "message.ack");
  send(foreign.id, "refused");
  await waitForMessage(ws, "error");

  expect(await frameCount("invalid", "4000")).toBe(1);
  expect(await frameCount("message.send", "ok")).toBe(1);
  expect(await frameCount("message.send", "4003")).toBe(1);
});
