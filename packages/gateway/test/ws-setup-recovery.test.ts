import { WebSocketTransport } from "@kithwire/chat-core";
import type pg from "pg";
import WebSocket from "ws";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";

let pool: pg.Pool;
let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  gateway = await startTestGateway();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await gateway?.stop();
  await pool?.end();
});

it("retries a real membership SQL failure with 1011 and establishes after database recovery", async () => {
  const closes: number[] = [];
  let attempts = 0;
  class RecordingSocket extends WebSocket {
    constructor(url: string, protocols: string[]) {
      super(url, protocols);
      attempts++;
      this.on("close", (code) => closes.push(code));
    }
  }
  vi.stubGlobal("WebSocket", RecordingSocket);
  const transport = new WebSocketTransport();
  let established = false;
  transport.onFrame((frame) => {
    if (frame.type === "connection.established") established = true;
  });
  let unavailable = false;
  try {
    // Only this test's database is used. A missing relation produces an actual
    // PostgreSQL error through the real membership repository and setup path.
    await pool.query(
      "ALTER TABLE channel_participants RENAME TO setup_unavailable_participants",
    );
    unavailable = true;
    transport.connect(gateway.wsUrl, await generateTestJWT("setup-recovery"));
    await expect
      .poll(() => closes.length, { timeout: 5000 })
      .toBeGreaterThanOrEqual(1);
    expect(closes.every((code) => code === 1011)).toBe(true);
    expect(established).toBe(false);
    expect(
      gateway.logs.some(
        (entry) => entry["message"] === "Connection setup failed",
      ),
    ).toBe(true);
    await pool.query(
      "ALTER TABLE setup_unavailable_participants RENAME TO channel_participants",
    );
    unavailable = false;
    await expect.poll(() => established, { timeout: 6000 }).toBe(true);
    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(transport.state).toBe("connected");
  } finally {
    transport.disconnect();
    if (unavailable) {
      await pool.query(
        "ALTER TABLE setup_unavailable_participants RENAME TO channel_participants",
      );
    }
  }
}, 15000);
