import { messageTopic } from "../src/fanout/notify-topics";
import { randomUUID } from "node:crypto";
import {
  SYNC_RECOVERY_CLOSE_CODE,
  syncRecoveryReason,
} from "@kithwire/chat-core";
import type pg from "pg";
import { afterEach, beforeAll, expect, it } from "vitest";
import {
  DEFAULT_FANOUT_RETRY,
  type FanoutRetryOptions,
} from "../src/fanout/fanout-retry";
import { FANOUTS_IN_FLIGHT } from "../src/fanout/notifier";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { fixtureBody } from "./helpers/fixture-body";
import {
  startTestGateway,
  type TestConfigOverrides,
  type TestGateway,
} from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import {
  roundTrip,
  createTestClient,
  waitForFrame,
  waitForMessage,
} from "./helpers/ws-client";

const SENDER = "fanout-timeout-sender";
const RECIPIENT = "fanout-timeout-recipient";
const FAILED_FANOUT = /Fan-out of a NOTIFY failed/;
const DELIVERY_DEADLINE_MS = 15_000;

interface Stalled {
  blocker: pg.PoolClient;
  gateway: TestGateway;
  pool: pg.Pool;
  channelId: string;
}
let stalled: Stalled | undefined;

beforeAll(() => resetDatabase(), 30_000);

afterEach(async () => {
  // A stop would otherwise wait out the stall.
  await stalled?.blocker.query("ROLLBACK");
  stalled?.blocker.release();
  await stalled?.gateway.stop();
  await stalled?.pool.end();
  stalled = undefined;
}, 30_000);

// Hold profile/authorization reads while the outbox and listener remain live.
async function startStalledGateway(
  fanoutRetry: FanoutRetryOptions,
  overrides: TestConfigOverrides = {},
) {
  const pool = createFixturePool();
  const blocker = await pool.connect();
  const gateway = await startTestGateway(overrides, { fanoutRetry });
  const created = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await generateTestJWT(SENDER)}`,
      "Content-Type": "application/json",
    },
    body: await fixtureBody({
      type: "fanout-timeout",
      participants: [
        { user_id: SENDER, role: "member" },
        { user_id: RECIPIENT, role: "member" },
      ],
    }),
  });
  const channelId = ((await created.json()) as { id: string }).id;
  stalled = { blocker, gateway, pool, channelId };
  return stalled;
}

const failedFanouts = ({ gateway }: Stalled) =>
  gateway.logs.filter((entry) => FAILED_FANOUT.test(String(entry["message"])));

async function until(condition: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition never held");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// Connects the recipient, then stores messages while the database link is
// too slow for the fan-out's reads; returns once `stored` held.
async function sendWhileStalled(
  setup: Stalled,
  { count = 1, stored = () => failedFanouts(setup).length > 0 } = {},
) {
  const ws = await createTestClient(
    setup.gateway.wsUrl,
    await generateTestJWT(RECIPIENT),
  );
  await waitForMessage(ws, "connection.established");
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.once("close", (code, reason) =>
      resolve({ code, reason: reason.toString() }),
    ),
  );

  await setup.blocker.query("BEGIN");
  await setup.blocker.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
  const clientMsgId = randomUUID();
  await setup.pool.query(
    "INSERT INTO messages (channel_id, sender_id, type, content, client_msg_id) SELECT $1, $2, 'text', 'stalled', CASE WHEN n = 1 THEN $3::uuid ELSE gen_random_uuid() END FROM generate_series(1, $4::int) AS n",
    [setup.channelId, SENDER, clientMsgId, count],
  );
  await until(stored, 60_000);
  return { ws, closed, clientMsgId };
}

const isMessage = (clientMsgId: string) => (frame: Record<string, unknown>) =>
  frame["type"] === "message.new" && frame["client_msg_id"] === clientMsgId;

// Found by the load baseline (docs/performance/2026-10-baseline.md): past the
// knee, fan-out reads exceeded REPOSITORY_CALL_TIMEOUT and the notifier logged
// the failure and skipped the message, so connected recipients never got it.
it("delivers a message whose fan-out read timed out once the database answers again", async () => {
  const setup = await startStalledGateway(DEFAULT_FANOUT_RETRY);
  const { ws, clientMsgId } = await sendWhileStalled(setup);
  await setup.blocker.query("ROLLBACK");

  const delivered = await waitForFrame(
    ws,
    isMessage(clientMsgId),
    "the stalled message",
    DELIVERY_DEADLINE_MS,
  );
  expect(delivered["content"]).toBe("stalled");
}, 120_000);

it("tells the channel's recipients to resync once every retry of a fan-out failed", async () => {
  const setup = await startStalledGateway({ retries: 0, initialDelayMs: 1 });
  const { closed } = await sendWhileStalled(setup);

  expect(await closed).toEqual({
    code: SYNC_RECOVERY_CLOSE_CODE,
    reason: syncRecoveryReason(setup.channelId),
  });
}, 120_000);

// The load baseline crashed the gateway when notifications piled up faster
// than fan-out drained them; past the listener's backlog they are dropped,
// and the recipients must hear of it.
it("tells the channel's recipients to resync when its notifications overflow the backlog", async () => {
  const setup = await startStalledGateway(DEFAULT_FANOUT_RETRY, {
    listenerBacklog: 1,
  });
  const quietUser = "quiet-shard-recipient";
  const quietToken = await generateTestJWT(quietUser);
  const quietChannel = setup.channelId.slice(0, 2) + randomUUID().slice(2);
  await setup.pool.query(
    "INSERT INTO channels(id,application_id,type) VALUES($1,'default','quiet')",
    [quietChannel],
  );
  await setup.pool.query(
    "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default',$2,'member')",
    [quietChannel, quietUser],
  );
  const quiet = await createTestClient(setup.gateway.wsUrl, quietToken);
  await waitForMessage(quiet, "connection.established");
  const quietCloses: number[] = [];
  quiet.on("close", (code) => quietCloses.push(code));
  const dropped = () =>
    setup.gateway.logs.some((entry) =>
      /dropped from a full backlog/.test(String(entry["message"])),
    );
  const { closed } = await sendWhileStalled(setup, {
    count: FANOUTS_IN_FLIGHT + 10,
    stored: dropped,
  });

  expect(await closed).toEqual({
    code: SYNC_RECOVERY_CLOSE_CODE,
    reason: syncRecoveryReason(setup.channelId),
  });
  await roundTrip(quiet);
  expect(quietCloses).toEqual([]);
}, 120_000);

// Fill every worker with a blocked local delivery, then interleave fleet traffic
// and one more local item. Fleet traffic must not spend backlog slots.
it("irrelevant fleet traffic cannot dilute a stalled local backlog", async () => {
  const setup = await startStalledGateway(DEFAULT_FANOUT_RETRY, {
    listenerBacklog: 300,
  });
  const { ws } = await sendWhileStalled(setup, {
    count: FANOUTS_IN_FLIGHT,
    stored: () => true,
  });
  const closes: number[] = [];
  ws.on("close", (code) => closes.push(code));
  // All first-batch notifications precede these on the same shard session.
  const absent = setup.channelId.slice(0, 2) + randomUUID().slice(2);
  await setup.pool.query(
    "SELECT pg_notify($1, json_build_object('channel_id', $2::text, 'id', n)::text) FROM generate_series(1, 1000) n",
    [messageTopic(setup.channelId), absent],
  );
  const marker = randomUUID();
  await setup.pool.query(
    "INSERT INTO messages(channel_id,sender_id,content,client_msg_id) VALUES($1,$2,'after fleet traffic',$3)",
    [setup.channelId, SENDER, marker],
  );
  // Let ingress run while the local read pool is still blocked.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(closes).toEqual([]);
  await setup.blocker.query("ROLLBACK");
  expect(
    await waitForFrame(
      ws,
      isMessage(marker),
      "local backlog marker",
      DELIVERY_DEADLINE_MS,
    ),
  ).toMatchObject({ content: "after fleet traffic" });
  expect(closes).toEqual([]);
}, 30_000);
