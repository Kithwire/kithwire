import { fixtureBody } from "./helpers/fixture-body";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { generateTestJWT } from "./helpers/jwt";
import {
  createTestClient,
  sendFrame,
  waitForFrame,
  waitForMessage,
} from "./helpers/ws-client";

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 15000);

async function authHeader(userId: string) {
  return { Authorization: `Bearer ${await generateTestJWT(userId)}` };
}

async function createChannel(
  participants: Array<{ user_id: string; role: string }>,
) {
  const res = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: {
      ...(await authHeader(participants[0]!.user_id)),
      "Content-Type": "application/json",
    },
    body: await fixtureBody({ type: "test", participants }),
  });
  return (await res.json()) as { id: string };
}

describe("Typing Indicators", () => {
  it("client A starts typing → client B receives typing.update", async () => {
    const ch = await createChannel([
      { user_id: "typ1", role: "admin" },
      { user_id: "typ2", role: "member" },
    ]);

    const ws1 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("typ1"),
    );
    await waitForMessage(ws1, "connection.established");
    const ws2 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("typ2"),
    );
    await waitForMessage(ws2, "connection.established");

    sendFrame(ws1, { type: "typing.start", channel_id: ch.id });

    const update = await waitForMessage(ws2, "typing.update");
    expect(update["channel_id"]).toBe(ch.id);
    expect(update["user_id"]).toBe("typ1");
    expect(update["is_typing"]).toBe(true);

    ws1.close();
    ws2.close();
  });
  // The expiry after five quiet seconds is test/ws-timers.test.ts's, under
  // TestClock.
});

describe("Presence Tracking", () => {
  it("connect broadcasts presence.update online", async () => {
    await createChannel([
      { user_id: "pres1", role: "admin" },
      { user_id: "pres2", role: "member" },
    ]);

    // pres2 connects first
    const ws2 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("pres2"),
    );
    await waitForMessage(ws2, "connection.established");

    // pres1 connects — this should trigger presence.update broadcast
    const ws1 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("pres1"),
    );
    await waitForMessage(ws1, "connection.established");

    const presUpdate = await waitForFrame(
      ws2,
      (m) => m["type"] === "presence.update" && m["user_id"] === "pres1",
    );
    expect(presUpdate["status"]).toBe("online");

    ws1.close();
    ws2.close();
  });
});

describe("Membership Changes", () => {
  it("adding participant via REST broadcasts participant.joined", async () => {
    const ch = await createChannel([{ user_id: "mem1", role: "admin" }]);

    const ws1 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("mem1"),
    );
    await waitForMessage(ws1, "connection.established");

    // Add a new participant via REST
    await fetch(`${gateway.httpUrl}/channels/${ch.id}/participants`, {
      method: "POST",
      headers: {
        ...(await authHeader("mem1")),
        "Content-Type": "application/json",
      },
      body: await fixtureBody({
        user_id: "mem_new",
        role: "member",
        metadata: { seat: "observer" },
      }),
    });

    // mem1 should receive participant.joined via PG NOTIFY → membership handler
    const joined = await waitForMessage(ws1, "participant.joined", 3000);
    expect(joined["channel_id"]).toBe(ch.id);
    expect(joined["user_id"]).toBe("mem_new");
    expect(joined["role"]).toBe("member");
    expect(joined["metadata"]).toEqual({ seat: "observer" });
    expect(Date.parse(joined["joined_at"] as string)).not.toBeNaN();

    ws1.close();
  });
});

describe("Graceful Shutdown", () => {
  it("tells connected clients it is closing, then closes them with 1001", async () => {
    const shuttingDown = await startTestGateway();
    try {
      const ws = await createTestClient(
        shuttingDown.wsUrl,
        await generateTestJWT("shutuser"),
      );
      await waitForMessage(ws, "connection.established");
      const closeCode = new Promise<number>((resolve) =>
        ws.once("close", resolve),
      );

      const stopped = shuttingDown.stop();

      const closing = await waitForMessage(ws, "connection.closing", 3000);
      expect(closing["reason"]).toBe("Server shutting down");
      expect(await closeCode).toBe(1001);
      await stopped;
    } finally {
      await shuttingDown.stop();
    }
  });
});
