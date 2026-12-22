import { randomUUID } from "node:crypto";
import { fuzzTimeout } from "@kithwire/chat-core/testing";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "../helpers/database";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import { createChannel } from "../helpers/rest-channels";
import { startPostgresProxy, type TcpProxy } from "../helpers/tcp-proxy";
import {
  createTestClient,
  sendFrame,
  waitForFrame,
  waitForMessage,
} from "../helpers/ws-client";
import { FUZZ_GATEWAY_LIMITS, fuzzFrames } from "./frame-fuzzer";

const PROBE = { intervalMs: 200, timeoutMs: 300, hardTimeoutMs: 20_000 };
const MAX_LATENCY_MS = 40;
const RECOVERY_DEADLINE_MS = 20000;
const STOP_DEADLINE_MS = 10000;

let pool: pg.Pool;
let proxy: TcpProxy;
let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  proxy = await startPostgresProxy();
  gateway = await startTestGateway(
    { ...FUZZ_GATEWAY_LIMITS, databaseUrl: proxy.databaseUrl },
    { listenerProbe: PROBE },
  );
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await proxy?.close();
  await pool?.end();
}, 30000);

const connect = async (userId: string) => {
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(userId),
  );
  await waitForMessage(ws, "connection.established", RECOVERY_DEADLINE_MS);
  return ws;
};

describe("the frame fuzzer under a slow and freezing database", () => {
  it(
    "keeps every per-frame invariant while Postgres latency changes",
    () =>
      fuzzFrames(gateway, pool, {
        prefix: "chaos",
        defaultRuns: 60,
        beforeFrame: (chaos) => proxy.setLatency(chaos % MAX_LATENCY_MS),
      }),
    fuzzTimeout() ?? 60_000,
  );

  it("recovers from a frozen link, delivers what was missed through sync, and stops", async () => {
    proxy.setLatency(0);
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "chaos-writer", role: "member" },
      { user_id: "chaos-reader", role: "member" },
    ]);
    const reader = await connect("chaos-reader");

    proxy.freezeOpenConnections();
    // Written while the gateway's links are dead: live delivery may miss it.
    const missed = await pool.query(
      `INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id)
         VALUES ($1,'chaos-writer','text','during the freeze',$2) RETURNING id`,
      [channel.id, randomUUID()],
    );

    // The gateway serves again: a new socket connects and is acked.
    await expect
      .poll(
        async () => {
          const writer = await connect("chaos-writer").catch(() => undefined);
          if (!writer) return false;
          const ref = randomUUID();
          sendFrame(writer, {
            type: "message.send",
            ref,
            channel_id: channel.id,
            client_msg_id: randomUUID(),
            content: "after the freeze",
          });
          return waitForFrame(writer, (f) => f["ref"] === ref, "ack", 2000)
            .then((ack) => ack["type"] === "message.ack")
            .catch(() => false)
            .finally(() => writer.close());
        },
        { timeout: RECOVERY_DEADLINE_MS, interval: 200 },
      )
      .toBe(true);

    reader.close();
    const back = await connect("chaos-reader");
    sendFrame(back, {
      type: "sync.request",
      channels: [{ channel_id: channel.id, last_msg_id: 0 }],
    });
    const synced = await waitForMessage(back, "sync.response");
    expect(
      (synced["messages"] as Array<{ id: number }>).map((m) => m.id),
    ).toContain(Number(missed.rows[0].id));

    const stopped = gateway.stop().then(() => "stopped");
    const deadline = new Promise((resolve) =>
      setTimeout(() => resolve("stuck"), STOP_DEADLINE_MS),
    );
    expect(await Promise.race([stopped, deadline])).toBe("stopped");
  }, 60_000);
});
