import { Duration } from "effect";
import type pg from "pg";
import type WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_FRAMES_IN_FLIGHT } from "../src/ws/connection-record";
import { CLOSE_HANDSHAKE_TIMEOUT } from "../src/ws/web-socket-transport";
import {
  createFixturePool,
  DATABASE_URL,
  resetDatabase,
} from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { connectRaw } from "./helpers/raw-ws";
import { metricValue } from "./helpers/metrics";
import { createChannel } from "./helpers/rest-channels";
import { startPostgresProxy } from "./helpers/tcp-proxy";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

const POLL_DEADLINE_MS = 5000;

let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
});

afterAll(async () => {
  await pool?.end();
});

const databaseUrlNamed = (baseUrl: string, applicationName: string) => {
  const url = new URL(baseUrl);
  url.searchParams.set("application_name", applicationName);
  return url.toString();
};

async function backendsOf(applicationName: string, waitingForLock = false) {
  const result = await pool.query(
    `SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE application_name = $1
        AND ($2::boolean IS FALSE OR wait_event_type = 'Lock')`,
    [applicationName, waitingForLock],
  );
  return result.rows[0].n as number;
}

async function connect(gateway: TestGateway, userId: string) {
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(userId),
  );
  await waitForMessage(ws, "connection.established");
  return ws;
}

function closeCodeOf(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once("close", resolve));
}

describe("per-user connection limit", () => {
  const LIMIT = 2;
  const ATTEMPTS = 6;

  it("admits exactly the limit when connections open at the same moment, and admits again once they close", async () => {
    const limited = await startTestGateway({ wsMaxConnectionsPerUser: LIMIT });
    try {
      const attempts = await Promise.allSettled(
        Array.from({ length: ATTEMPTS }, () => connect(limited, "racing-user")),
      );

      const admitted = attempts.filter((a) => a.status === "fulfilled");
      const refused = attempts.filter((a) => a.status === "rejected");
      expect(admitted).toHaveLength(LIMIT);
      expect(refused).toHaveLength(ATTEMPTS - LIMIT);
      for (const attempt of refused) {
        expect(String(attempt.reason)).toContain("429");
      }

      for (const attempt of admitted) attempt.value.close();
      await expect
        .poll(
          () =>
            connect(limited, "racing-user").then(
              () => "admitted",
              () => "refused",
            ),
          { timeout: POLL_DEADLINE_MS },
        )
        .toBe("admitted");
    } finally {
      await limited.stop();
    }
  });
});

describe("upgrade requests", () => {
  it("does not upgrade a request for any path other than /ws", async () => {
    const gateway = await startTestGateway();
    try {
      const elsewhere = gateway.wsUrl.replace(/\/ws$/, "/elsewhere");
      await expect(
        createTestClient(elsewhere, await generateTestJWT("path-user")),
      ).rejects.toThrow(/socket hang up|ECONNRESET/);
    } finally {
      await gateway.stop();
    }
  });
});

describe("frame size", () => {
  it("closes a socket that sends a frame over the payload cap with 1009", async () => {
    const gateway = await startTestGateway({ wsMaxPayloadBytes: 1024 });
    try {
      const ws = await connect(gateway, "oversized-sender");
      const closed = new Promise<number>((resolve) =>
        ws.once("close", (code) => resolve(code)),
      );
      sendFrame(ws, { type: "typing.start", padding: "x".repeat(2048) });
      expect(await closed).toBe(1009);
    } finally {
      await gateway.stop();
    }
  });
});

describe("frames from the moment the socket exists", () => {
  it("handles a frame sent while setup is still running, after setup", async () => {
    const proxy = await startPostgresProxy();
    const gateway = await startTestGateway({ databaseUrl: proxy.databaseUrl });
    try {
      const channel = await createChannel(gateway.httpUrl, [
        { user_id: "early-user", role: "member" },
      ]);
      proxy.setLatency(100);

      const ws = await createTestClient(
        gateway.wsUrl,
        await generateTestJWT("early-user"),
      );
      sendFrame(ws, {
        type: "sync.request",
        channels: [{ channel_id: channel.id, last_msg_id: 0 }],
      });

      const order: string[] = [];
      const answered = waitForMessage(ws, "sync.response").then(() =>
        order.push("sync.response"),
      );
      await waitForMessage(ws, "connection.established");
      order.push("connection.established");
      await answered;
      expect(order).toEqual(["connection.established", "sync.response"]);
    } finally {
      await gateway.stop();
      await proxy.close();
    }
  });
});

describe("frames in flight per connection", () => {
  const EXTRA_FRAMES = 16;
  const APPLICATION = "kithwire-backpressure-probe";

  async function lockMessages() {
    const locker = await pool.connect();
    await locker.query("BEGIN");
    await locker.query("LOCK TABLE messages IN ACCESS EXCLUSIVE MODE");
    return async () => {
      await locker.query("ROLLBACK");
      locker.release();
    };
  }

  it("runs at most the bound concurrently, never drops a frame, and never delays other frames below it", async () => {
    const gateway = await startTestGateway({
      databaseUrl: databaseUrlNamed(DATABASE_URL, APPLICATION),
      dbReadPoolMax: MAX_FRAMES_IN_FLIGHT + 8,
    });
    let unlock: (() => Promise<void>) | undefined;
    try {
      const channel = await createChannel(gateway.httpUrl, [
        { user_id: "busy-user", role: "member" },
        { user_id: "quiet-user", role: "member" },
      ]);
      const busy = await connect(gateway, "busy-user");
      const quiet = await connect(gateway, "quiet-user");
      // Every sync.request reads `messages`, so each waits on this lock in
      // Postgres for as long as the test holds it.
      unlock = await lockMessages();
      const sync = () =>
        sendFrame(busy, {
          type: "sync.request",
          channels: [{ channel_id: channel.id, last_msg_id: 0 }],
        });
      const blocked = () => backendsOf(APPLICATION, true);

      // One slot below the bound is free, so typing is not held up.
      for (let i = 0; i < MAX_FRAMES_IN_FLIGHT - 1; i++) sync();
      await expect
        .poll(blocked, { timeout: POLL_DEADLINE_MS })
        .toBe(MAX_FRAMES_IN_FLIGHT - 1);
      sendFrame(busy, { type: "typing.start", channel_id: channel.id });
      expect((await waitForMessage(quiet, "typing.update"))["user_id"]).toBe(
        "busy-user",
      );

      // Past the bound the rest waits unread, not started and not dropped.
      for (let i = 0; i < EXTRA_FRAMES + 1; i++) sync();
      await expect
        .poll(blocked, { timeout: POLL_DEADLINE_MS })
        .toBe(MAX_FRAMES_IN_FLIGHT);

      // Another connection is not held up by this one's backlog, and the
      // gateway kept working meanwhile without starting more of them.
      sendFrame(quiet, { type: "typing.start", channel_id: channel.id });
      expect((await waitForMessage(busy, "typing.update"))["user_id"]).toBe(
        "quiet-user",
      );
      expect(await blocked()).toBe(MAX_FRAMES_IN_FLIGHT);

      await unlock();
      unlock = undefined;
      for (let i = 0; i < MAX_FRAMES_IN_FLIGHT + EXTRA_FRAMES; i++) {
        await waitForMessage(busy, "sync.response");
      }
    } finally {
      await unlock?.();
      await gateway.stop();
    }
  }, 30000);
});

describe("a client that closes while every frame slot is blocked", () => {
  const APPLICATION = "kithwire-blocked-disconnect-probe";
  // Enough to fill the frames in flight, the queue behind them and whatever the
  // socket buffers, so that the connection stops reading the socket.
  const FLOOD = MAX_FRAMES_IN_FLIGHT * 3;
  const RELEASE_DEADLINE_MS = 10000;

  it("releases its registration and slot while Postgres still holds the frames, and leaves nothing behind", async () => {
    const gateway = await startTestGateway({
      databaseUrl: databaseUrlNamed(DATABASE_URL, APPLICATION),
      dbReadPoolMax: MAX_FRAMES_IN_FLIGHT + 8,
      wsMaxConnectionsPerUser: 1,
    });
    const gauge = (name: string) => metricValue(gateway.httpUrl, name);
    const holder = await pool.connect();
    let unlocked = false;
    const unlock = async () => {
      if (unlocked) return;
      unlocked = true;
      await holder.query("ROLLBACK");
      holder.release();
    };
    try {
      const channel = await createChannel(gateway.httpUrl, [
        { user_id: "flooding-user", role: "member" },
      ]);
      const connectionsBefore = await gauge("kithwire_ws_connections");
      const channelsBefore = await gauge("kithwire_listener_topics");

      const ws = await connect(gateway, "flooding-user");
      expect(await gauge("kithwire_ws_connections")).toBe(
        connectionsBefore + 1,
      );
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE messages IN ACCESS EXCLUSIVE MODE");
      for (let i = 0; i < FLOOD; i++) {
        sendFrame(ws, {
          type: "sync.request",
          channels: [{ channel_id: channel.id, last_msg_id: 0 }],
        });
      }
      await expect
        .poll(() => backendsOf(APPLICATION, true), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(MAX_FRAMES_IN_FLIGHT);

      const closed = closeCodeOf(ws);
      ws.close();
      await closed;

      // The lock is still held: every frame is still waiting in Postgres.
      await expect
        .poll(() => gauge("kithwire_ws_connections"), {
          timeout: RELEASE_DEADLINE_MS,
        })
        .toBe(connectionsBefore);
      await expect
        .poll(
          () =>
            connect(gateway, "flooding-user").then(
              (again) => {
                again.close();
                return "admitted";
              },
              () => "refused",
            ),
          { timeout: RELEASE_DEADLINE_MS },
        )
        .toBe("admitted");

      await unlock();
      await expect
        .poll(() => gauge("kithwire_listener_topics"), {
          timeout: RELEASE_DEADLINE_MS,
        })
        .toBe(channelsBefore);
      await expect
        .poll(() => backendsOf(APPLICATION, true), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(0);
    } finally {
      await unlock();
      await gateway.stop();
    }
  }, 40000);
});

describe("shutdown", () => {
  const SLOW_DATABASE_MS = 400;
  const APPLICATION = "kithwire-shutdown-probe";

  it("closes a client with a frame in flight (closing, then 1001) and leaves nothing running", async () => {
    const proxy = await startPostgresProxy();
    const gateway = await startTestGateway({
      databaseUrl: databaseUrlNamed(proxy.databaseUrl, APPLICATION),
    });
    try {
      const channel = await createChannel(gateway.httpUrl, [
        { user_id: "leaving-user", role: "member" },
      ]);
      const ws = await connect(gateway, "leaving-user");
      const closeCode = closeCodeOf(ws);
      proxy.setLatency(SLOW_DATABASE_MS);
      sendFrame(ws, {
        type: "sync.request",
        channels: [{ channel_id: channel.id, last_msg_id: 0 }],
      });

      const stopped = gateway.stop();

      const closing = await waitForMessage(ws, "connection.closing");
      expect(closing["reason"]).toBe("Server shutting down");
      expect(await closeCode).toBe(1001);
      await stopped;

      await expect(fetch(`${gateway.httpUrl}/metrics`)).rejects.toThrow();
      await expect
        .poll(() => backendsOf(APPLICATION), { timeout: POLL_DEADLINE_MS })
        .toBe(0);
    } finally {
      await gateway.stop();
      await proxy.close();
    }
  });

  it("does not wait out the drain period when nobody is connected", async () => {
    const DRAIN_MS = 10_000;
    const gateway = await startTestGateway({}, { drainMs: DRAIN_MS });
    const startedAt = Date.now();
    await gateway.stop();
    expect(Date.now() - startedAt).toBeLessThan(DRAIN_MS / 2);
  });

  it("cuts off a client that never answers the close frame", async () => {
    const gateway = await startTestGateway();
    const { socket } = await connectRaw(gateway, "silent-user");
    try {
      socket.pause();
      const startedAt = Date.now();
      await gateway.stop();
      expect(Date.now() - startedAt).toBeLessThan(
        Duration.toMillis(CLOSE_HANDSHAKE_TIMEOUT) + POLL_DEADLINE_MS,
      );
    } finally {
      socket.destroy();
      await gateway.stop();
    }
  }, 20000);

  it("survives an invalid frame from a client whose socket is already closing", async () => {
    // 1001 close frame with the shutdown reason: opcode, length, code.
    const CLOSE_1001 = Buffer.from([0x88, 0x16, 0x03, 0xe9]);
    // FIN with all reserved bits set: invalid, and masked with a zero-length payload.
    const INVALID_FRAME = Buffer.from([0xf1, 0x80, 1, 2, 3, 4]);
    const uncaught: Array<unknown> = [];
    const record = (error: unknown) => uncaught.push(error);
    process.on("uncaughtException", record);
    const gateway = await startTestGateway();
    const { socket, waitFor } = await connectRaw(gateway, "hostile-user");
    try {
      const stopped = gateway.stop();
      await waitFor(CLOSE_1001);
      // The request ends once the server has detached from the socket, which
      // still waits for our half of the close handshake.
      await expect
        .poll(
          () =>
            gateway.logs.some((log) => log["message"] === "WebSocket closed"),
          { timeout: POLL_DEADLINE_MS },
        )
        .toBe(true);
      socket.write(INVALID_FRAME);
      // The stop ends with the socket, after ws has parsed the frame.
      await stopped;
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", record);
      socket.destroy();
      await gateway.stop();
    }
  }, 20000);
});
