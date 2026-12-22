import { randomUUID } from "node:crypto";
import type pg from "pg";
import WebSocket from "ws";
import { afterAll, beforeAll, expect, it } from "vitest";
import { MAX_FRAMES_IN_FLIGHT } from "../src/ws/connection-record";
import {
  createFixturePool,
  DATABASE_URL,
  resetDatabase,
} from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

const PING_INTERVAL_MS = 200;
const DEAD_CLIENT_DEADLINE_MS = 5000;
const POLL_DEADLINE_MS = 5000;
const APPLICATION = "kithwire-heartbeat-probe";

let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  const url = new URL(DATABASE_URL);
  url.searchParams.set("application_name", APPLICATION);
  gateway = await startTestGateway(
    {
      databaseUrl: url.toString(),
      dbPoolMax: MAX_FRAMES_IN_FLIGHT + 8,
      dbReadPoolMax: MAX_FRAMES_IN_FLIGHT + 8,
      rateLimitMessagesPerUserPerMin: 1000,
      rateLimitMessagesPerChannelPerMin: 1000,
    },
    { pingIntervalMs: PING_INTERVAL_MS },
  );
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

function connectWithoutAnsweringPings(token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      gateway.wsUrl,
      ["kithwire", `kithwire-token.${token}`],
      {
        autoPong: false,
      },
    );
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

function closedWithin(ws: WebSocket, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Socket was not closed by the server")),
      timeoutMs,
    );
    ws.once("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function pingsReceived(ws: WebSocket, count: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = 0;
    const onPing = () => {
      if (++seen < count) return;
      ws.off("ping", onPing);
      ws.off("close", onClose);
      resolve();
    };
    const onClose = (code: number) =>
      reject(new Error(`Closed with ${code} after ${seen} pings`));
    ws.on("ping", onPing);
    ws.once("close", onClose);
  });
}

async function backendsWaitingForLock() {
  const result = await pool.query(
    `SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE application_name = $1 AND wait_event_type = 'Lock'`,
    [APPLICATION],
  );
  return result.rows[0].n as number;
}

it("closes a client that stops answering pings and keeps a healthy one", async () => {
  const { id: channelId } = await createChannel(gateway.httpUrl, [
    { user_id: "healthy-client", role: "member" },
  ]);

  const healthy = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("healthy-client"),
  );
  await waitForMessage(healthy, "connection.established");
  const silent = await connectWithoutAnsweringPings(
    await generateTestJWT("silent-client"),
  );

  await closedWithin(silent, DEAD_CLIENT_DEADLINE_MS);

  expect(healthy.readyState).toBe(WebSocket.OPEN);
  sendFrame(healthy, {
    type: "message.send",
    ref: "after-heartbeat",
    channel_id: channelId,
    msg_type: "text",
    content: "still here",
    client_msg_id: crypto.randomUUID(),
  });
  const ack = await waitForMessage(healthy, "message.ack");
  expect(ack["ref"]).toBe("after-heartbeat");
}, 15000);

// Found under Stream load (S4 at 3x overload, 158 closes 1006): a connection
// with every frame slot taken stops reading its socket, so a pong waits
// unparsed behind the frames and the client looked dead.
it("keeps a flooding client while its frames wait, and closes it once it is silent", async () => {
  // Enough to fill the frames in flight, the queue behind them and the
  // socket reader's buffer, so that the gateway stops reading the socket.
  const FLOOD = MAX_FRAMES_IN_FLIGHT * 4;
  const PINGS_WHILE_BLOCKED = 4;
  const { id: channelId } = await createChannel(gateway.httpUrl, [
    { user_id: "flooding-client", role: "member" },
  ]);
  const flooding = await connectWithoutAnsweringPings(
    await generateTestJWT("flooding-client"),
  );
  // Its pongs are written behind its frames, as a real client's are.
  const answer = (data: Buffer) => flooding.pong(data);
  flooding.on("ping", answer);
  await new Promise((resolve) => flooding.once("message", resolve));
  const locker = await pool.connect();
  let locked = true;
  const unlock = async () => {
    if (!locked) return;
    locked = false;
    await locker.query("ROLLBACK");
    locker.release();
  };
  try {
    // Every accepted send inserts a message, even with warm authorization snapshots.
    await locker.query("BEGIN");
    await locker.query("LOCK TABLE messages IN ACCESS EXCLUSIVE MODE");
    for (let i = 0; i < FLOOD; i++) {
      flooding.send(
        JSON.stringify({
          type: "message.send",
          ref: `flood-${i}`,
          channel_id: channelId,
          client_msg_id: randomUUID(),
          msg_type: "text",
          content: "x".repeat(5000),
        }),
      );
    }
    await expect
      .poll(backendsWaitingForLock, { timeout: POLL_DEADLINE_MS })
      .toBe(MAX_FRAMES_IN_FLIGHT);

    await pingsReceived(flooding, PINGS_WHILE_BLOCKED);
    expect(flooding.readyState).toBe(WebSocket.OPEN);

    flooding.off("ping", answer);
    await unlock();
    expect(await closedWithin(flooding, DEAD_CLIENT_DEADLINE_MS)).toBe(1006);
  } finally {
    await unlock();
  }
}, 20000);
