import type pg from "pg";
import type WebSocket from "ws";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { MEMBERSHIP_TOPIC } from "../src/fanout/notify-topics";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT, provisionUsers } from "./helpers/jwt";
import { startPostgresProxy, type TcpProxy } from "./helpers/tcp-proxy";
import {
  createTestClient,
  received,
  roundTrip,
  sendFrame,
  waitForFrame,
  waitForMessage,
} from "./helpers/ws-client";

// memberships changed while the lane holding kithwire_membership was
// lost are reconciled with what is stored, without closing every socket.
// One lane holds every global topic, as lane 0 does with fewer lanes.
const PROBE = { intervalMs: 100, timeoutMs: 2000, hardTimeoutMs: 6000 };
const RECOVERY_DEADLINE_MS = 15_000;
const GAP_QUERY = "membership_deletion_watermark";

let proxy: TcpProxy;
let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  pool = createFixturePool();
  proxy = await startPostgresProxy();
  gateway = await startTestGateway(
    { databaseUrl: proxy.databaseUrl, listenerConnections: 1 },
    { listenerProbe: PROBE },
  );
}, 15_000);

beforeEach(() => resetDatabase());

afterAll(async () => {
  await gateway?.stop();
  await proxy?.close();
  await pool?.end();
}, 15_000);

async function channel(
  members: ReadonlyArray<string>,
  admin?: string,
): Promise<string> {
  await provisionUsers(members);
  const id = (
    await pool.query(
      "INSERT INTO channels(application_id,type) VALUES('default','recovery') RETURNING id",
    )
  ).rows[0].id as string;
  for (const user of members)
    await pool.query(
      "INSERT INTO channel_participants(channel_id,application_id,user_id,role,is_admin) VALUES($1,'default',$2,'member',$3)",
      [id, user, user === admin],
    );
  return id;
}

interface Socket {
  ws: WebSocket;
  closes: number[];
}

async function connect(user: string): Promise<Socket> {
  const ws = await createTestClient(gateway.wsUrl, await generateTestJWT(user));
  await waitForMessage(ws, "connection.established");
  const closes: number[] = [];
  ws.on("close", (code) => closes.push(code));
  return { ws, closes };
}

const frameIn =
  (type: string, channelId: string, fields: Record<string, unknown> = {}) =>
  (frame: Record<string, unknown>) =>
    frame["type"] === type &&
    frame["channel_id"] === channelId &&
    Object.entries(fields).every(([key, value]) => frame[key] === value);

const waitIn = (
  { ws }: Socket,
  type: string,
  channelId: string,
  fields: Record<string, unknown> = {},
) =>
  waitForFrame(
    ws,
    frameIn(type, channelId, fields),
    `${type} in ${channelId}`,
    RECOVERY_DEADLINE_MS,
  );

async function send({ ws }: Socket, channelId: string, content: string) {
  const ref = `send-${crypto.randomUUID()}`;
  sendFrame(ws, {
    type: "message.send",
    ref,
    channel_id: channelId,
    client_msg_id: crypto.randomUUID(),
    content,
  });
  return waitForFrame(
    ws,
    (frame) => frame["ref"] === ref,
    `the answer to ${ref}`,
  );
}

const sql = (text: string, values: ReadonlyArray<unknown> = []) =>
  pool.query(text, [...values]);

// Changes made while the membership lane is frozen are never delivered on
// it: cutting the frozen link drops them and loses the lane.
async function loseMembershipLane(changes: () => Promise<void>) {
  const reconnects = await metric("kithwire_listener_reconnects_total");
  expect(proxy.freezeConnectionsListeningTo(MEMBERSHIP_TOPIC)).toBe(1);
  await changes();
  expect(proxy.closeConnectionsListeningTo(MEMBERSHIP_TOPIC)).toBe(1);
  await expect
    .poll(() => metric("kithwire_listener_reconnects_total"), {
      timeout: RECOVERY_DEADLINE_MS,
    })
    .toBe(reconnects + 1);
}

async function metric(name: string): Promise<number> {
  const metrics = await fetch(`${gateway.httpUrl}/metrics`).then((r) =>
    r.text(),
  );
  return Number(metrics.match(new RegExp(`^${name} (\\d+)`, "m"))?.[1] ?? 0);
}

// The database clock, two and a half seconds after `at`: a lane checkpoint
// after then leaves that commit outside the gap's two-second overlap.
async function outsideOverlap(at: string) {
  await expect
    .poll(
      async () =>
        (
          await sql(
            "SELECT clock_timestamp() > $1::timestamptz + interval '2.5 seconds' AS past",
            [at],
          )
        ).rows[0].past,
      { timeout: 5000, interval: 100 },
    )
    .toBe(true);
}

it("reconciles joins, removals, rejoins and an archive missed by a lost membership lane without closing sockets", async () => {
  const conversation = await channel(["alice", "bob"], "alice");
  const rejoined = await channel(["alice", "dora"]);
  const archived = await channel(["erin"]);
  const history = await channel(["alice"]);
  await channel(["quinn"]);
  await channel(["rex"]);
  const [alice, bob, carol, dora, erin, quinn, rex] = await Promise.all(
    ["alice", "bob", "carol", "dora", "erin", "quinn", "rex"].map(connect),
  );
  const rexClosed = new Promise<number>((resolve) =>
    rex!.ws.once("close", resolve),
  );
  // A message posted before carol is added to `history`, inside her join
  // window, and dispatched long enough before the loss to be no gap.
  await send(alice!, history, "before carol joined");
  const posted = (
    await sql(
      "SELECT created_at::text AS at FROM messages WHERE channel_id = $1",
      [history],
    )
  ).rows[0].at as string;
  await outsideOverlap(posted);
  const gapReads = proxy.statementsContaining(GAP_QUERY);

  await loseMembershipLane(async () => {
    await sql(
      "UPDATE channel_participants SET left_at = now() WHERE channel_id = $1 AND user_id = 'bob'",
      [conversation],
    );
    await sql(
      "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default','carol','member')",
      [conversation],
    );
    await sql(
      "INSERT INTO channel_participants(channel_id,application_id,user_id,role,joined_at) VALUES($1,'default','carol','member',$2::timestamptz + interval '1 second')",
      [history, posted],
    );
    await sql(
      "UPDATE channel_participants SET left_at = now() WHERE channel_id = $1 AND user_id = 'dora'",
      [rejoined],
    );
    await sql(
      "UPDATE channel_participants SET left_at = NULL, joined_at = now(), role = 'rejoined' WHERE channel_id = $1 AND user_id = 'dora'",
      [rejoined],
    );
    await sql("UPDATE channels SET status = 'archived' WHERE id = $1", [
      archived,
    ]);
    // kithwire_auth rides the same lane.
    await sql(
      "UPDATE sessions SET revoked_at = now() WHERE user_id = 'rex' AND application_id = 'default'",
    );
  });

  // Joins: registered, announced, and caught up like live joins.
  await waitIn(carol!, "participant.joined", conversation, {
    user_id: "carol",
  });
  await waitIn(alice!, "participant.joined", conversation, {
    user_id: "carol",
  });
  await waitIn(carol!, "participant.joined", history, { user_id: "carol" });
  expect(
    await waitIn(carol!, "message.new", history, {
      content: "before carol joined",
    }),
  ).toBeDefined();
  // Removal: the channel is told, the removed member no longer hears it.
  await waitIn(alice!, "participant.left", conversation, { user_id: "bob" });
  // Rejoin: still a member, announced with the stored role.
  await waitIn(dora!, "participant.joined", rejoined, {
    user_id: "dora",
    role: "rejoined",
  });
  expect(proxy.statementsContaining(GAP_QUERY) - gapReads).toBe(1);

  expect(await send(alice!, conversation, "after recovery")).toMatchObject({
    type: "message.ack",
  });
  await waitIn(carol!, "message.new", conversation, {
    content: "after recovery",
  });
  expect(await send(bob!, conversation, "removed")).toMatchObject({
    type: "error",
    code: 4003,
  });
  await roundTrip(bob!.ws);
  expect(
    received(bob!.ws, "message.new").filter(
      (frame) => frame["channel_id"] === conversation,
    ),
  ).toEqual([]);
  expect(await send(dora!, rejoined, "back again")).toMatchObject({
    type: "message.ack",
  });
  // The archive, on kithwire_control, was missed on the same lane: the
  // reconnect flushes snapshots and refreshes capabilities.
  expect(
    (await waitIn(erin!, "channel.capabilities", archived))["capabilities"],
  ).not.toContain("message.send");
  expect(await send(erin!, archived, "archived")).toMatchObject({
    type: "error",
    code: 4003,
  });
  // The missed revocation: the reconnect sweeps sessions at once, well
  // before the 60-second sweep.
  expect(await rexClosed).toBe(4001);

  for (const socket of [alice, bob, carol, dora, erin, quinn])
    await roundTrip(socket!.ws);
  expect(
    [alice, bob, carol, dora, erin, quinn].flatMap((s) => s!.closes),
  ).toEqual([]);
  expect(
    gateway.logs.some((entry) =>
      String(entry["message"]).includes(
        "Missed membership notifications reconciled",
      ),
    ),
  ).toBe(true);
}, 30_000);

it("reconciles membership notifications dropped from a full backlog instead of closing every socket", async () => {
  const conversation = await channel(["alice"]);
  const behind = await startTestGateway({ listenerBacklog: 1 });
  try {
    const connectTo = async (user: string): Promise<Socket> => {
      const ws = await createTestClient(
        behind.wsUrl,
        await generateTestJWT(user),
      );
      await waitForMessage(ws, "connection.established");
      const closes: number[] = [];
      ws.on("close", (code) => closes.push(code));
      return { ws, closes };
    };
    const [alice, carol] = await Promise.all(["alice", "carol"].map(connectTo));
    // One transaction: its notifications arrive together, far past a
    // backlog of one, and the join is among them.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT pg_notify('kithwire_membership', json_build_object(
           'application_id', 'default', 'channel_id', gen_random_uuid(),
           'user_id', 'nobody-' || n, 'role', 'member', 'action', 'joined',
           'joined_at', now())::text)
         FROM generate_series(1, 2000) AS n`,
      );
      await client.query(
        "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default','carol','member')",
        [conversation],
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    await waitIn(carol!, "participant.joined", conversation, {
      user_id: "carol",
    });
    await waitIn(alice!, "participant.joined", conversation, {
      user_id: "carol",
    });
    await expect
      .poll(() =>
        behind.logs.some((entry) =>
          String(entry["message"]).includes(
            "Missed membership notifications reconciled",
          ),
        ),
      )
      .toBe(true);
    for (const socket of [alice, carol]) await roundTrip(socket!.ws);
    expect([alice, carol].flatMap((s) => s!.closes)).toEqual([]);
  } finally {
    await behind.stop();
  }
}, 30_000);

it("reconnects every socket when a participant row was deleted during the loss", async () => {
  const conversation = await channel(["alice", "bob"]);
  await channel(["quinn"]);
  const [alice, quinn] = await Promise.all(["alice", "quinn"].map(connect));
  const closed = [alice!, quinn!].map(
    ({ ws }) =>
      new Promise<[number, string]>((resolve) =>
        ws.once("close", (code, reason) => resolve([code, reason.toString()])),
      ),
  );

  await loseMembershipLane(async () => {
    await sql(
      "DELETE FROM channel_participants WHERE channel_id = $1 AND user_id = 'bob'",
      [conversation],
    );
  });

  expect(await Promise.all(closed)).toEqual([
    [1011, "Membership changes missed"],
    [1011, "Membership changes missed"],
  ]);
}, 30_000);
