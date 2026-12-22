import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  waitForFrame,
  waitForMessage,
} from "./helpers/ws-client";

const pool = createFixturePool();
let channelId: string;
let token: string;
beforeAll(async () => {
  await resetDatabase();
  const gateway = await startTestGateway();
  try {
    channelId = (
      await createChannel(gateway.httpUrl, [
        { user_id: "recovery-sender", role: "member" },
      ])
    ).id;
    token = await generateTestJWT("recovery-sender");
  } finally {
    await gateway.stop();
  }
});
afterAll(() => pool.end());

it("recipients on both gateways receive sync closes when a committed notification cannot progress", async () => {
  const id = (
    await pool.query(
      "INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id) VALUES($1,'recovery-sender','text','missed',$2) RETURNING id",
      [channelId, randomUUID()],
    )
  ).rows[0].id;
  await pool.query(
    "UPDATE message_outbox SET enqueued_at=clock_timestamp()-interval '10 seconds' WHERE message_id=$1",
    [id],
  );
  const blocker = await pool.connect();
  await blocker.query("BEGIN");
  await blocker.query("SELECT * FROM message_outbox FOR UPDATE");
  const gateways = await Promise.all([startTestGateway(), startTestGateway()]);
  try {
    const sockets = await Promise.all(
      gateways.map((gateway) => createTestClient(gateway.wsUrl, token)),
    );
    const closed = sockets.map(
      (socket) =>
        new Promise<{ code: number; reason: string }>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("outbox recovery did not close the socket")),
            8000,
          );
          socket.once("close", (code, reason) => {
            clearTimeout(timer);
            resolve({ code, reason: reason.toString() });
          });
        }),
    );
    await Promise.all(
      sockets.map((socket) => waitForMessage(socket, "connection.established")),
    );
    expect(await Promise.all(closed)).toEqual([
      { code: 1011, reason: `sync:${channelId}` },
      { code: 1011, reason: `sync:${channelId}` },
    ]);
    expect(
      (await pool.query("SELECT count(*)::int AS count FROM message_outbox"))
        .rows[0].count,
    ).toBe(1);
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
    await Promise.all(gateways.map((gateway) => gateway.stop()));
  }
}, 12000);

for (const fault of ["failure", "timeout"] as const) {
  it(`a progress read ${fault} keeps sockets open and delivers the pending message after recovery`, async () => {
    const gateway = await startTestGateway();
    const blocker = await pool.connect();
    try {
      const socket = await createTestClient(gateway.wsUrl, token);
      await waitForMessage(socket, "connection.established");
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE message_outbox IN ACCESS EXCLUSIVE MODE");
      await blocker.query(
        "INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id) VALUES($1,'recovery-sender','text',$2,$3)",
        [channelId, `after ${fault}`, randomUUID()],
      );
      if (fault === "failure") {
        await blocker.query(
          "ALTER TABLE message_outbox RENAME TO hidden_message_outbox",
        );
        await blocker.query("COMMIT");
      }
      await expect
        .poll(
          () =>
            gateway.logs.some((log) =>
              String(log["message"]).includes(
                "Cannot verify message notification progress",
              ),
            ),
          { timeout: 7000 },
        )
        .toBe(true);
      await expect
        .poll(
          async () => {
            const metrics = await fetch(`${gateway.httpUrl}/metrics`).then(
              (response) => response.text(),
            );
            return Number(
              metrics.match(
                /^kithwire_outbox_progress_failures_total (\d+)/m,
              )?.[1],
            );
          },
          { timeout: 7000 },
        )
        .toBeGreaterThanOrEqual(2);
      expect(
        gateway.logs.filter((log) =>
          String(log["message"]).includes(
            "Cannot verify message notification progress",
          ),
        ),
      ).toHaveLength(1);
      const pong = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("socket did not stay live")),
          1000,
        );
        socket.once("pong", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.ping();
      });
      await pong;
      if (fault === "failure") {
        await blocker.query(
          "ALTER TABLE hidden_message_outbox RENAME TO message_outbox",
        );
      } else {
        await blocker.query("COMMIT");
      }
      expect(
        (
          await waitForFrame(
            socket,
            (frame) =>
              frame["type"] === "message.new" &&
              frame["content"] === `after ${fault}`,
            "the recovered pending message",
            5000,
          )
        )["content"],
      ).toBe(`after ${fault}`);
      expect(socket.readyState).toBe(1);
      socket.close();
    } finally {
      await blocker.query("ROLLBACK");
      await blocker.query(
        "DO $$ BEGIN IF to_regclass('hidden_message_outbox') IS NOT NULL THEN ALTER TABLE hidden_message_outbox RENAME TO message_outbox; END IF; END $$",
      );
      blocker.release();
      await gateway.stop();
    }
  }, 15000);
}

it("delivers a transaction held open through six progress checks without a sync close", async () => {
  const gateway = await startTestGateway();
  const writer = await pool.connect();
  const checks = async () => {
    const metrics = await fetch(`${gateway.httpUrl}/metrics`).then((response) =>
      response.text(),
    );
    return Number(
      metrics.match(/^kithwire_outbox_progress_checks_total (\d+)/m)?.[1],
    );
  };
  try {
    const socket = await createTestClient(gateway.wsUrl, token);
    await waitForMessage(socket, "connection.established");
    const initial = await checks();
    const began = performance.now();
    await writer.query("BEGIN");
    await writer.query(
      "INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id) VALUES($1,'recovery-sender','text','slow transaction',$2)",
      [channelId, randomUUID()],
    );
    await expect
      .poll(checks, { timeout: 8000 })
      .toBeGreaterThanOrEqual(initial + 6);
    expect(performance.now() - began).toBeGreaterThan(5000);
    const delivered = waitForMessage(socket, "message.new");
    await writer.query("COMMIT");
    expect((await delivered)["content"]).toBe("slow transaction");
    expect(socket.readyState).toBe(1);
    socket.close();
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
    await gateway.stop();
  }
}, 12000);
