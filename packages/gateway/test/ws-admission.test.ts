import {
  type ConnectionState,
  createWebSocket,
  WebSocketTransport,
} from "@kithwire/chat-core";
import net from "node:net";
import type pg from "pg";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createFixturePool,
  DATABASE_URL,
  resetDatabase,
} from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { labelledSamples, metricValue } from "./helpers/metrics";
import { createTestClient, waitForMessage } from "./helpers/ws-client";

const POLL_DEADLINE_MS = 5000;
const SETUPS = "kithwire_ws_connection_setups";

let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
});

afterAll(async () => {
  await pool?.end();
});

// A gateway admitting `bound` setups at once, whose backends are counted by
// `application`.
async function boundedGateway(bound: number, application: string) {
  const url = new URL(DATABASE_URL);
  url.searchParams.set("application_name", application);
  return startTestGateway({
    databaseUrl: url.toString(),
    wsMaxConcurrentSetups: bound,
  });
}

async function backendsWaitingForLock(application: string) {
  const result = await pool.query(
    `SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE application_name = $1 AND wait_event_type = 'Lock'`,
    [application],
  );
  return result.rows[0].n as number;
}

// Holds `table` locked, so every statement reading it waits, until released.
async function lockTable(table: "sessions" | "channel_participants") {
  const locker = await pool.connect();
  await locker.query("BEGIN");
  await locker.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
  let held = true;
  return async () => {
    if (!held) return;
    held = false;
    await locker.query("ROLLBACK");
    locker.release();
  };
}

// The HTTP answer to an upgrade request, or "upgraded".
function upgradeAnswer(gateway: TestGateway, token: string) {
  return new Promise<{ status: number; retryAfter?: string } | "upgraded">(
    (resolve, reject) => {
      const ws = new WebSocket(gateway.wsUrl, [
        "kithwire",
        `kithwire-token.${token}`,
      ]);
      ws.once("unexpected-response", (request, response) => {
        resolve({
          status: response.statusCode ?? 0,
          retryAfter: response.headers["retry-after"],
        });
        request.destroy();
      });
      ws.once("open", () => {
        resolve("upgraded");
        ws.terminate();
      });
      ws.on("error", reject);
    },
  );
}

// A client whose setup is under way: its upgrade request was sent.
function startConnecting(gateway: TestGateway, token: string) {
  const ws = new WebSocket(gateway.wsUrl, [
    "kithwire",
    `kithwire-token.${token}`,
  ]);
  ws.on("error", () => {});
  return ws;
}

// An upgrade request on a bare TCP socket, which the caller can end cleanly
// (a FIN, not a reset) before any answer.
function sendUpgradeRequest(gateway: TestGateway, token: string) {
  const socket = net.connect(
    Number(new URL(gateway.httpUrl).port),
    "127.0.0.1",
  );
  socket.on("error", () => {});
  socket.write(
    [
      "GET /ws HTTP/1.1",
      "Host: localhost",
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Version: 13",
      `Sec-WebSocket-Protocol: kithwire, kithwire-token.${token}`,
      "",
      "",
    ].join("\r\n"),
  );
  return socket;
}

describe("connection setups above the bound", () => {
  const BOUND = 2;
  const APPLICATION = "kithwire-admission-probe";

  it("are refused with 503 and Retry-After before the upgrade, counted, and admitted again once setups finish", async () => {
    const gateway = await boundedGateway(BOUND, APPLICATION);
    const tokens = await Promise.all(
      ["admitted-0", "admitted-1", "refused", "later"].map((user) =>
        generateTestJWT(user),
      ),
    );
    const unlock = await lockTable("sessions");
    try {
      // Each session read waits on the lock, holding its setup's permit.
      const setups = tokens
        .slice(0, BOUND)
        .map((token) => createTestClient(gateway.wsUrl, token));
      await expect
        .poll(() => backendsWaitingForLock(APPLICATION), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(BOUND);
      expect(await metricValue(gateway.httpUrl, SETUPS)).toBe(BOUND);

      expect(await upgradeAnswer(gateway, tokens[2]!)).toEqual({
        status: 503,
        retryAfter: "1",
      });
      const refusals = await labelledSamples(
        gateway.httpUrl,
        "kithwire_ws_admissions_refused_total",
      );
      expect(refusals.get('reason="setup_limit"')).toBe(1);

      await unlock();
      for (const setup of setups) {
        await waitForMessage(await setup, "connection.established");
      }
      // The permit covers setup only: both sockets stay open.
      await expect
        .poll(() => metricValue(gateway.httpUrl, SETUPS), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(0);
      const later = await createTestClient(gateway.wsUrl, tokens[3]!);
      await waitForMessage(later, "connection.established");
    } finally {
      await unlock();
      await gateway.stop();
    }
  }, 20000);

  it("gives the permit back when the client leaves during setup, before or after the upgrade", async () => {
    const application = `${APPLICATION}-leaving`;
    const gateway = await boundedGateway(1, application);
    const revoked = await generateTestJWT("leaving-revoked");
    await pool.query(
      "UPDATE sessions SET revoked_at = NOW() WHERE user_id = 'leaving-revoked'",
    );
    const valid = await generateTestJWT("leaving-valid");
    const unlocks: Array<() => Promise<void>> = [];
    try {
      // Before the upgrade: the client leaves while its session read waits.
      // Nothing reads the socket then, so the permit is held until the read
      // returns (at most the 10 s repository bound) and the refusal finds
      // the client gone.
      unlocks.push(await lockTable("sessions"));
      const early = sendUpgradeRequest(gateway, revoked);
      await expect
        .poll(() => backendsWaitingForLock(application), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(1);
      early.end();
      await unlocks.pop()?.();
      await expect
        .poll(() => metricValue(gateway.httpUrl, SETUPS), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(0);

      // After the upgrade: memberships are read once the socket is open.
      unlocks.push(await lockTable("channel_participants"));
      const upgraded = startConnecting(gateway, valid);
      await new Promise((resolve) => upgraded.once("open", resolve));
      expect(await metricValue(gateway.httpUrl, SETUPS)).toBe(1);
      upgraded.terminate();
      await expect
        .poll(() => metricValue(gateway.httpUrl, SETUPS), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(0);
      await unlocks.pop()?.();

      const again = await createTestClient(gateway.wsUrl, valid);
      await waitForMessage(again, "connection.established");
    } finally {
      for (const unlock of unlocks) await unlock();
      await gateway.stop();
    }
  }, 20000);

  it("gives the permit back when setup fails", async () => {
    const gateway = await boundedGateway(1, `${APPLICATION}-failing`);
    const token = await generateTestJWT("failing-setup");
    let unavailable = false;
    try {
      await pool.query(
        "ALTER TABLE channel_participants RENAME TO admission_unavailable_participants",
      );
      unavailable = true;
      const failing = await createTestClient(gateway.wsUrl, token);
      expect(
        await new Promise((resolve) => failing.once("close", resolve)),
      ).toBe(1011);
      await pool.query(
        "ALTER TABLE admission_unavailable_participants RENAME TO channel_participants",
      );
      unavailable = false;

      const again = await createTestClient(gateway.wsUrl, token);
      await waitForMessage(again, "connection.established");
    } finally {
      if (unavailable)
        await pool.query(
          "ALTER TABLE admission_unavailable_participants RENAME TO channel_participants",
        );
      await gateway.stop();
    }
  }, 20000);
});

describe("setup rate refusals", () => {
  it("answers 503 with Retry-After and counts setup_rate independently of concurrent setups", async () => {
    const gateway = await startTestGateway({ wsMaxSetupsPerSecond: 1 });
    try {
      const answers = await Promise.all(
        Array.from({ length: 8 }, () => upgradeAnswer(gateway, "invalid")),
      );
      const refused = answers.filter((answer) => answer !== "upgraded");
      expect(refused.length).toBeGreaterThan(0);
      for (const answer of refused)
        expect(answer).toEqual({ status: 503, retryAfter: "1" });
      const metrics = await labelledSamples(
        gateway.httpUrl,
        "kithwire_ws_admissions_refused_total",
      );
      expect(metrics.get('reason="setup_rate"')).toBe(refused.length);
      await expect.poll(() => metricValue(gateway.httpUrl, SETUPS)).toBe(0);
    } finally {
      await gateway.stop();
    }
  });
});

describe("other refusals before the upgrade", () => {
  it("counts a connection over its user's limit, answered 429", async () => {
    const gateway = await startTestGateway({ wsMaxConnectionsPerUser: 1 });
    try {
      const token = await generateTestJWT("limited-user");
      const first = await createTestClient(gateway.wsUrl, token);
      await waitForMessage(first, "connection.established");
      expect(await upgradeAnswer(gateway, token)).toEqual({
        status: 429,
        retryAfter: undefined,
      });
      const refusals = await labelledSamples(
        gateway.httpUrl,
        "kithwire_ws_admissions_refused_total",
      );
      expect(refusals.get('reason="user_limit"')).toBe(1);
    } finally {
      await gateway.stop();
    }
  });

  it("answers 503 with Retry-After while the gateway stops, counted as stopping", async () => {
    const gateway = await startTestGateway({}, { drainMs: 1000 });
    const connected = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("draining-user"),
    );
    await waitForMessage(connected, "connection.established");
    const token = await generateTestJWT("late-user");
    const closing = waitForMessage(connected, "connection.closing");
    const stopped = gateway.stop();
    try {
      await closing;
      expect(await upgradeAnswer(gateway, token)).toEqual({
        status: 503,
        retryAfter: "1",
      });
      const refusals = await labelledSamples(
        gateway.httpUrl,
        "kithwire_ws_admissions_refused_total",
      );
      expect(refusals.get('reason="stopping"')).toBe(1);
    } finally {
      await stopped;
    }
  });
});

describe("the TypeScript SDK refused with 503", () => {
  it("backs off and reconnects, never treating it as an authentication failure", async () => {
    const application = "kithwire-admission-sdk-probe";
    const gateway = await boundedGateway(1, application);
    const states: ConnectionState[] = [];
    let unlock: (() => Promise<void>) | undefined;
    // Node's own WebSocket: what browsers and React Native report for a
    // refused upgrade (no status, a 1006 close) is what it reports.
    const transport = new WebSocketTransport({
      createSocket: createWebSocket,
      random: () => 0.1,
    });
    transport.onStateChange((state) => states.push(state));
    try {
      const blockingToken = await generateTestJWT("sdk-blocker");
      const token = await generateTestJWT("sdk-user");
      unlock = await lockTable("sessions");
      startConnecting(gateway, blockingToken);
      await expect
        .poll(() => backendsWaitingForLock(application), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(1);

      transport.connect(gateway.wsUrl, token);
      await expect
        .poll(() => states.includes("reconnecting"), {
          timeout: POLL_DEADLINE_MS,
        })
        .toBe(true);
      expect(
        (
          await labelledSamples(
            gateway.httpUrl,
            "kithwire_ws_admissions_refused_total",
          )
        ).get('reason="setup_limit"'),
      ).toBeGreaterThan(0);

      await unlock();
      await expect
        .poll(() => transport.state, { timeout: POLL_DEADLINE_MS })
        .toBe("connected");
      expect(states).not.toContain("unauthorized");
    } finally {
      transport.disconnect();
      await unlock?.();
      await gateway.stop();
    }
  }, 20000);
});
