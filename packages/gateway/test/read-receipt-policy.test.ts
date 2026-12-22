import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminPath, adminRequest } from "./helpers/admin-auth";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

const pool = createFixturePool();
let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool.end();
}, 15000);

// Authorization changes go through the Admin API, which invalidates the
// gateway's snapshots once the change is stored. A row written straight to
// Postgres takes effect only when its kithwire_control notification arrives
//, so the next request could still be decided on the cached
// policy or channel.
async function adminCall(method: string, path: string, body: unknown) {
  const response = await adminRequest(
    gateway,
    method,
    adminPath("default", path),
    body,
  );
  expect(response.status).toBe(200);
}

const setPolicy = (policy: unknown) => adminCall("PUT", "/policy", policy);

async function fixture(status: "active" | "ended" | "archived") {
  const author = `author-${randomUUID()}`;
  const reader = `reader-${randomUUID()}`;
  const channel = await createChannel(gateway.httpUrl, [
    { user_id: author, role: "member" },
    { user_id: reader, role: "member" },
  ]);
  const result = await pool.query<{ id: string }>(
    "INSERT INTO messages (channel_id,sender_id,type,content,client_msg_id) VALUES ($1,$2,'text','Already delivered',$3) RETURNING id",
    [channel.id, author, randomUUID()],
  );
  const messageId = Number(result.rows[0]!.id);
  await adminCall("PATCH", `/channels/${channel.id}`, { status });
  await setPolicy({
    preset: "collaborative",
    deny: { member: ["message.send"] },
  });
  return { author, reader, channelId: channel.id, messageId };
}

describe("read receipt authorization", () => {
  it.each(["active", "ended", "archived"] as const)(
    "lets a read-only member mark an %s channel read over REST and WebSocket",
    async (status) => {
      const { author, reader, channelId, messageId } = await fixture(status);
      const token = await generateTestJWT(reader);
      const authorWs = await createTestClient(
        gateway.wsUrl,
        await generateTestJWT(author),
      );
      await waitForMessage(authorWs, "connection.established");
      const readerWs = await createTestClient(gateway.wsUrl, token);
      await waitForMessage(readerWs, "connection.established");

      const response = await fetch(
        `${gateway.httpUrl}/channels/${channelId}/read`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ last_read_msg_id: messageId }),
        },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(await waitForMessage(authorWs, "read.updated")).toMatchObject({
        channel_id: channelId,
        user_id: reader,
        last_read_msg_id: messageId,
      });

      // A read is announced only when it moves the position forward.
      const later = await pool.query<{ id: string }>(
        "INSERT INTO messages (channel_id,sender_id,type,content,client_msg_id) VALUES ($1,$2,'text','Later',$3) RETURNING id",
        [channelId, author, randomUUID()],
      );
      const laterId = Number(later.rows[0]!.id);
      sendFrame(readerWs, {
        type: "read.update",
        channel_id: channelId,
        last_read_msg_id: laterId,
      });
      expect(await waitForMessage(authorWs, "read.updated")).toMatchObject({
        channel_id: channelId,
        user_id: reader,
        last_read_msg_id: laterId,
      });
      await expect(waitForMessage(readerWs, "error", 200)).rejects.toThrow(
        /Timeout/,
      );
      const receipt = await pool.query(
        "SELECT last_read_msg_id FROM read_receipts WHERE channel_id=$1 AND user_id=$2",
        [channelId, reader],
      );
      expect(Number(receipt.rows[0]?.last_read_msg_id)).toBe(laterId);
    },
  );

  it("silently drops valid read, typing and stream frames from a non-member", async () => {
    const { channelId, messageId } = await fixture("active");
    const outsider = `outsider-${randomUUID()}`;
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT(outsider),
    );
    await waitForMessage(ws, "connection.established");
    const streamId = randomUUID();
    for (const frame of [
      { type: "read.update", last_read_msg_id: messageId },
      { type: "typing.start" },
      { type: "typing.stop" },
      {
        type: "stream.update",
        stream_id: streamId,
        kind: "text",
        text: "No access",
      },
      { type: "stream.end", stream_id: streamId, status: "cancelled" },
    ])
      sendFrame(ws, { ...frame, channel_id: channelId });
    await expect(waitForMessage(ws, "error", 500)).rejects.toThrow(/Timeout/);
    const result = await pool.query(
      "SELECT 1 FROM read_receipts WHERE channel_id=$1 AND user_id=$2",
      [channelId, outsider],
    );
    expect(result.rowCount).toBe(0);
  });

  it("reports a member policy denial over REST and WebSocket without saving a receipt", async () => {
    const { reader, channelId, messageId } = await fixture("active");
    const token = await generateTestJWT(reader);
    const ws = await createTestClient(gateway.wsUrl, token);
    await waitForMessage(ws, "connection.established");
    await setPolicy({
      preset: "collaborative",
      deny: { member: ["channel.read"] },
    });
    const response = await fetch(
      `${gateway.httpUrl}/channels/${channelId}/read`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ last_read_msg_id: messageId }),
      },
    );
    expect(response.status).toBe(403);
    sendFrame(ws, {
      type: "read.update",
      channel_id: channelId,
      last_read_msg_id: messageId,
    });
    expect(await waitForMessage(ws, "error")).toMatchObject({
      code: 4003,
      message: "Action denied by policy",
    });
    const receipts = await pool.query(
      "SELECT 1 FROM read_receipts WHERE channel_id=$1 AND user_id=$2",
      [channelId, reader],
    );
    expect(receipts.rowCount).toBe(0);
  });

  it("rejects a WebSocket read receipt bound to another channel's message", async () => {
    const own = await fixture("active");
    const other = await fixture("active");
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT(own.reader),
    );
    await waitForMessage(ws, "connection.established");
    sendFrame(ws, {
      type: "read.update",
      channel_id: own.channelId,
      last_read_msg_id: other.messageId,
    });
    expect(await waitForMessage(ws, "error")).toMatchObject({ code: 4000 });
    const receipts = await pool.query(
      "SELECT 1 FROM read_receipts WHERE channel_id=$1 AND user_id=$2",
      [own.channelId, own.reader],
    );
    expect(receipts.rowCount).toBe(0);
  });
});
