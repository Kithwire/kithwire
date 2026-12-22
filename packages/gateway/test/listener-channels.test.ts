import { afterAll, beforeAll, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { startPostgresProxy, type TcpProxy } from "./helpers/tcp-proxy";
import {
  createTestClient,
  received,
  roundTrip,
  waitForMessage,
  waitForFrame,
} from "./helpers/ws-client";

const pool = createFixturePool();
let proxy: TcpProxy;
let gateway: TestGateway;
const first = "3f000000-0000-4000-8000-000000000001";
const second = "3f000000-0000-4000-8000-000000000002";

beforeAll(async () => {
  await resetDatabase();
  await generateTestJWT("shard-a");
  await generateTestJWT("shard-b");
  await pool.query(
    "INSERT INTO channels(id, application_id, type) VALUES ($1, 'default', 'shard'), ($2, 'default', 'shard')",
    [first, second],
  );
  await pool.query(
    "INSERT INTO channel_participants(channel_id, application_id, user_id, role) VALUES ($1, 'default', 'shard-a', 'member'), ($2, 'default', 'shard-b', 'member')",
    [first, second],
  );
  proxy = await startPostgresProxy();
  gateway = await startTestGateway({ databaseUrl: proxy.databaseUrl });
});
afterAll(async () => {
  await gateway?.stop();
  await proxy?.close();
  await pool.end();
});
const connect = async (user: string) => {
  const ws = await createTestClient(gateway.wsUrl, await generateTestJWT(user));
  await waitForMessage(ws, "connection.established");
  return ws;
};
const insert = (channel: string, sender: string) =>
  pool.query(
    "INSERT INTO messages(channel_id,sender_id,content,client_msg_id) VALUES($1,$2,'shard delivery',gen_random_uuid())",
    [channel, sender],
  );

it("delivers after connect, isolates channels sharing a shard, and issues no LISTEN or UNLISTEN", async () => {
  const listens = proxy.statementsContaining("LISTEN ");
  expect(listens).toBe(260);
  const a = await connect("shard-a");
  const b = await connect("shard-b");
  await insert(first, "shard-a");
  expect(await waitForMessage(a, "message.new")).toMatchObject({
    channel_id: first,
  });
  await insert(second, "shard-b");
  expect(await waitForMessage(b, "message.new")).toMatchObject({
    channel_id: second,
  });
  await Promise.all([roundTrip(a), roundTrip(b)]);
  expect(received(a, "message.new")).toEqual([]);
  expect(received(b, "message.new")).toEqual([]);
  expect(proxy.statementsContaining("LISTEN ")).toBe(listens);
});

it("delivers a membership add without issuing LISTEN", async () => {
  const a = await connect("shard-a");
  const listens = proxy.statementsContaining("LISTEN ");
  await pool.query(
    "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default','shard-a','member')",
    [second],
  );
  await waitForMessage(a, "participant.joined");
  await insert(second, "shard-b");
  expect(await waitForMessage(a, "message.new")).toMatchObject({
    channel_id: second,
  });
  expect(proxy.statementsContaining("LISTEN ")).toBe(listens);
});

// Hold lane 0, but let shard 0x3f (lane 3) deliver before the join arrives.
it.each([false, true])(
  "catches up an immediate post when membership arrives last (local peer: %s)",
  async (localPeer) => {
    const joiner = `joiner-${crypto.randomUUID()}`;
    const a = await connect(joiner);
    const observer = await connect("shard-a");
    const channel = "3f" + crypto.randomUUID().slice(2);
    await pool.query(
      "INSERT INTO channels(id,application_id,type) VALUES($1,'default','race')",
      [channel],
    );
    let peer: Awaited<ReturnType<typeof connect>> | undefined;
    if (localPeer) {
      await pool.query(
        "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default','shard-b','member')",
        [channel],
      );
      peer = await connect("shard-b");
      await roundTrip(peer);
    }
    expect(proxy.freezeConnectionsListeningTo("kithwire_membership")).toBe(1);
    let id: number;
    try {
      await pool.query(
        "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default',$2,'member')",
        [channel, joiner],
      );
      const rows = await pool.query(
        "INSERT INTO messages(channel_id,sender_id,content,client_msg_id) VALUES($1,'shard-a','immediate join message',gen_random_uuid()) RETURNING id",
        [channel],
      );
      id = Number(rows.rows[0].id);
      if (peer)
        await waitForFrame(
          peer,
          (frame) => frame["type"] === "message.new" && frame["id"] === id,
          "the peer delivery before membership",
        );
      // Dispatcher drains in ID order. The observer's later same-shard delivery
      // proves ingress has already seen the joiner's message while lane 0 is held.
      await insert(first, "shard-a");
      await waitForMessage(observer, "message.new");
      expect(received(a, "message.new")).toEqual([]);
    } finally {
      proxy.thawOpenConnections();
    }
    expect(
      await waitForFrame(
        a,
        (frame) => frame["type"] === "message.new" && frame["id"] === id,
        "the pre-membership message",
      ),
    ).toMatchObject({ channel_id: channel, content: "immediate join message" });
    if (peer) {
      await roundTrip(peer);
      expect(received(peer, "message.new")).toEqual([]);
    }
  },
);

it("logs window overflow and requests recovery only from the newly joined sockets", async () => {
  const user = `large-join-${crypto.randomUUID()}`;
  const joiner = await connect(user);
  const channel = "3f" + crypto.randomUUID().slice(2);
  await pool.query(
    "INSERT INTO channels(id,application_id,type) VALUES($1,'default','large-join')",
    [channel],
  );
  await pool.query(
    "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default','shard-b','member')",
    [channel],
  );
  const peer = await connect("shard-b");
  await pool.query(
    "INSERT INTO messages(channel_id,sender_id,content,client_msg_id) SELECT $1,'shard-b','history',gen_random_uuid() FROM generate_series(1,101)",
    [channel],
  );
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    joiner.once("close", (code, reason) =>
      resolve({ code, reason: reason.toString() }),
    ),
  );
  await pool.query(
    "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default',$2,'member')",
    [channel, user],
  );
  expect(await closed).toEqual({ code: 1011, reason: `sync:${channel}` });
  expect(
    gateway.logs.some((entry) =>
      JSON.stringify(entry).includes(
        "Membership message catch-up exceeded window cap",
      ),
    ),
  ).toBe(true);
  await roundTrip(peer);
  expect(peer.readyState).toBe(1);
});

it.each([20, 150])(
  "keeps a join into %i old messages open without replaying history",
  async (count) => {
    const user = `old-join-${crypto.randomUUID()}`;
    const joiner = await connect(user);
    const observer = await connect("shard-a");
    const channel = "3f" + crypto.randomUUID().slice(2);
    await pool.query(
      "INSERT INTO channels(id,application_id,type) VALUES($1,'default','old-join')",
      [channel],
    );
    await pool.query(
      "INSERT INTO messages(channel_id,sender_id,content,client_msg_id,created_at) SELECT $1,'shard-a','old history',gen_random_uuid(),NOW() - interval '1 day' FROM generate_series(1,$2::int)",
      [channel, count],
    );
    // A later same-shard delivery proves old notifications have drained.
    await insert(first, "shard-a");
    await waitForMessage(observer, "message.new");
    await pool.query(
      "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default',$2,'member')",
      [channel, user],
    );
    await waitForMessage(joiner, "participant.joined");
    expect(joiner.readyState).toBe(1);
    await roundTrip(joiner);
    expect(received(joiner, "message.new")).toEqual([]);
  },
);

it("catches a lower id committed after the join and a higher id", async () => {
  const user = `late-join-${crypto.randomUUID()}`;
  const joiner = await connect(user);
  const observer = await connect("shard-a");
  const channel = "3f" + crypto.randomUUID().slice(2);
  await pool.query(
    "INSERT INTO channels(id,application_id,type) VALUES($1,'default','late-join')",
    [channel],
  );
  const transaction = await pool.connect();
  expect(proxy.freezeConnectionsListeningTo("kithwire_membership")).toBe(1);
  let lower: number;
  let higher: number;
  try {
    await transaction.query("BEGIN");
    const earlier = await transaction.query(
      "INSERT INTO messages(channel_id,sender_id,content,client_msg_id) VALUES($1,'shard-a','lower id late commit',gen_random_uuid()) RETURNING id, created_at",
      [channel],
    );
    lower = Number(earlier.rows[0].id);
    // Fix the join cursor 1 s after the earlier transaction timestamp, inside
    // the overlap, without making wall-clock sleeps part of the test.
    await pool.query(
      "INSERT INTO channel_participants(channel_id,application_id,user_id,role,joined_at) VALUES($1,'default',$2,'member',$3::timestamptz + interval '1 second')",
      [channel, user, earlier.rows[0].created_at],
    );
    const later = await pool.query(
      "INSERT INTO messages(channel_id,sender_id,content,client_msg_id) VALUES($1,'shard-a','higher id first commit',gen_random_uuid()) RETURNING id",
      [channel],
    );
    higher = Number(later.rows[0].id);
    await transaction.query("COMMIT");
    await insert(first, "shard-a");
    await waitForMessage(observer, "message.new");
    expect(received(joiner, "message.new")).toEqual([]);
  } finally {
    await transaction.query("ROLLBACK");
    transaction.release();
    proxy.thawOpenConnections();
  }
  await waitForMessage(joiner, "participant.joined");
  expect(lower).toBeLessThan(higher);
  expect(received(joiner, "message.new").map((frame) => frame["id"])).toEqual([
    lower,
    higher,
  ]);
  expect(joiner.readyState).toBe(1);
});
