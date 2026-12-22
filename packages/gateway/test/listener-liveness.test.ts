import { dispatchOutbox } from "./helpers/outbox";
import { fixtureBody } from "./helpers/fixture-body";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { startPostgresProxy, type TcpProxy } from "./helpers/tcp-proxy";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
  roundTrip,
} from "./helpers/ws-client";

const MEMBER = "liveness-member";
const PROBE = { intervalMs: 100, timeoutMs: 2000, hardTimeoutMs: 6000 };
const RECOVERY_DEADLINE_MS = 15000;

let proxy: TcpProxy;
let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  proxy = await startPostgresProxy();
  gateway = await startTestGateway(
    { databaseUrl: proxy.databaseUrl, listenerConnections: 1 },
    { listenerProbe: PROBE },
  );
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await proxy?.close();
  await pool?.end();
}, 15000);

async function createChannel(member = MEMBER): Promise<string> {
  const res = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await generateTestJWT(member)}`,
      "Content-Type": "application/json",
    },
    body: await fixtureBody({
      type: "liveness",
      participants: [{ user_id: member, role: "member" }],
    }),
  });
  return ((await res.json()) as { id: string }).id;
}

async function metric(name: string): Promise<number> {
  const metrics = await fetch(`${gateway.httpUrl}/metrics`).then((r) =>
    r.text(),
  );
  const match = metrics.match(new RegExp(`^${name} (\\d+)`, "m"));
  return Number(match?.[1] ?? 0);
}

it("delivers queued messages without any 1011 close after a freeze longer than the old timeout", async () => {
  const channelId = await createChannel();
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(MEMBER),
  );
  await waitForMessage(ws, "connection.established");
  const closes: number[] = [];
  ws.on("close", (code) => closes.push(code));
  const before = await metric("kithwire_listener_probe_waits_total");
  const reconnects = await metric("kithwire_listener_reconnects_total");
  const delayed = waitForMessage(ws, "message.new", RECOVERY_DEADLINE_MS);
  proxy.freezeOpenConnections();
  try {
    const inserted = await pool.query(
      "INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id) VALUES($1,$2,'text','queued during temporary freeze',gen_random_uuid()) RETURNING id",
      [channelId, MEMBER],
    );
    await dispatchOutbox();
    await expect
      .poll(() => metric("kithwire_listener_probe_waits_total"), {
        timeout: 5000,
      })
      .toBeGreaterThan(before);
    proxy.thawOpenConnections();
    expect(await delayed).toMatchObject({
      id: Number(inserted.rows[0].id),
      content: "queued during temporary freeze",
    });
    await roundTrip(ws);
    expect(closes).toEqual([]);
    expect(await metric("kithwire_listener_reconnects_total")).toBe(reconnects);
    await expect
      .poll(() => metric("kithwire_listener_slow_probes_total"))
      .toBeGreaterThan(0);
    expect(
      gateway.logs.some((entry) =>
        JSON.stringify(entry).includes(
          "Postgres listener probe answered slowly",
        ),
      ),
    ).toBe(true);
  } finally {
    proxy.thawOpenConnections();
  }
}, 15_000);

it("recovers a lost lane and resyncs changed channels while quiet channels stay connected", async () => {
  const channelId = await createChannel();
  const quietMember = "quiet-member";
  await generateTestJWT(quietMember);
  const quietChannel = channelId.slice(0, 2) + crypto.randomUUID().slice(2);
  await pool.query(
    "INSERT INTO channels(id,application_id,type) VALUES($1,'default','quiet')",
    [quietChannel],
  );
  await pool.query(
    "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default',$2,'member')",
    [quietChannel, quietMember],
  );
  const quiet = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(quietMember),
  );
  await waitForMessage(quiet, "connection.established");
  const quietCloses: number[] = [];
  quiet.on("close", (code) => quietCloses.push(code));
  const token = await generateTestJWT(MEMBER);
  const ws = await createTestClient(gateway.wsUrl, token);
  await waitForMessage(ws, "connection.established");
  const closed = new Promise<{ code: number; reason: string }>(
    (resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("listener gap did not close the recipient")),
        RECOVERY_DEADLINE_MS,
      );
      ws.once("close", (code, reason) => {
        clearTimeout(timer);
        resolve({ code, reason: reason.toString() });
      });
    },
  );
  const gapQueries = proxy.statementsContaining(
    "FROM channel_dispatch_watermarks",
  );
  proxy.freezeOpenConnections();
  await pool.query(
    `INSERT INTO messages(channel_id, sender_id, type, content, client_msg_id)
     VALUES ($1, $2, 'text', 'during freeze', gen_random_uuid())`,
    [channelId, MEMBER],
  );
  // Another healthy gateway can announce while this listener is frozen.
  // Recovery must not rely on a still-pending outbox record.
  await dispatchOutbox();
  expect(
    Number(
      (await pool.query("SELECT count(*) FROM message_outbox")).rows[0].count,
    ),
  ).toBe(0);
  expect(await closed).toEqual({ code: 1011, reason: `sync:${channelId}` });
  await expect
    .poll(() => metric("kithwire_listener_reconnects_total"), {
      timeout: RECOVERY_DEADLINE_MS,
    })
    .toBeGreaterThanOrEqual(gateway.config.listenerConnections);
  await pool.query(
    "INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id) VALUES($1,$2,'text','dispatcher recovery barrier',gen_random_uuid())",
    [channelId, MEMBER],
  );
  await expect
    .poll(
      async () =>
        Number(
          (await pool.query("SELECT count(*) FROM message_outbox")).rows[0]
            .count,
        ),
      { timeout: RECOVERY_DEADLINE_MS },
    )
    .toBe(0);
  expect(
    proxy.statementsContaining("FROM channel_dispatch_watermarks") - gapQueries,
  ).toBe(1);
  expect(
    await metric(
      'kithwire_listener_lanes_lost_total\\{reason="hard_timeout"\\}',
    ),
  ).toBe(1);
  await roundTrip(quiet);
  expect(quietCloses).toEqual([]);
  const recovered = await createTestClient(gateway.wsUrl, token);
  await waitForMessage(recovered, "connection.established");
  sendFrame(recovered, {
    type: "sync.request",
    channels: [{ channel_id: channelId, last_msg_id: 0 }],
  });
  expect(
    (await waitForMessage(recovered, "sync.response"))["messages"],
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ content: "during freeze" }),
    ]),
  );
  await pool.query(
    `INSERT INTO messages(channel_id, sender_id, type, content, client_msg_id)
     VALUES ($1, $2, 'text', 'after recovery', gen_random_uuid())`,
    [channelId, MEMBER],
  );
  expect(
    (await waitForMessage(recovered, "message.new", RECOVERY_DEADLINE_MS))[
      "content"
    ],
  ).toBe("after recovery");
}, 30000);
