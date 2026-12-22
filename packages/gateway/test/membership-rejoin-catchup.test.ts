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
  sendFrame,
  waitForFrame,
  waitForMessage,
} from "./helpers/ws-client";

// a member who stays connected while they leave and rejoin during
// a lost membership lane is caught up from the rejoin, as a live join is,
// whatever clock the rejoin was written with: the rejoin is told by its
// activation (migration 021). Four lanes: kithwire_membership is on lane 0 and
// kithwire_control on lane 2, both frozen here, so the channel's message shard
// is pinned to lane 1 or 3 (an odd first byte).
const PROBE = { intervalMs: 100, timeoutMs: 2000, hardTimeoutMs: 6000 };
const DEADLINE_MS = 15_000;
const CATCH_UP_QUERY = "WITH recent AS MATERIALIZED";

let proxy: TcpProxy;
let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  pool = createFixturePool();
  proxy = await startPostgresProxy();
  gateway = await startTestGateway(
    { databaseUrl: proxy.databaseUrl, listenerConnections: 4 },
    { listenerProbe: PROBE },
  );
}, 15_000);

beforeEach(() => resetDatabase());

afterAll(async () => {
  await gateway?.stop();
  await proxy?.close();
  await pool?.end();
}, 15_000);

const sql = (text: string, values: ReadonlyArray<unknown> = []) =>
  pool.query(text, [...values]);

async function channel(members: ReadonlyArray<string>): Promise<string> {
  await provisionUsers(members);
  const id = (
    await sql(
      "INSERT INTO channels(id,application_id,type) VALUES((lpad(to_hex(floor(random() * 128)::int * 2 + 1), 2, '0') || substring(gen_random_uuid()::text from 3))::uuid,'default','rejoin') RETURNING id",
    )
  ).rows[0].id as string;
  for (const user of members)
    await sql(
      "INSERT INTO channel_participants(channel_id,application_id,user_id,role) VALUES($1,'default',$2,'member')",
      [id, user],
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

const waitIn = (
  { ws }: Socket,
  type: string,
  channelId: string,
  fields: Record<string, unknown> = {},
) =>
  waitForFrame(
    ws,
    (frame) =>
      frame["type"] === type &&
      frame["channel_id"] === channelId &&
      Object.entries(fields).every(([key, value]) => frame[key] === value),
    `${type} in ${channelId}`,
    DEADLINE_MS,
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

interface Rejoin {
  // The SET clause beyond left_at = NULL and the role.
  readonly set: string;
  // Written by a transaction begun before the channel was created.
  readonly early?: boolean;
  // A role update of the active member 2.2 s later, before recovery.
  readonly roleUpdate?: boolean;
}

const REJOINS: ReadonlyArray<readonly [string, Rejoin]> = [
  ["joined_at now()", { set: "joined_at = now()" }],
  [
    "an earlier joined_at",
    { set: "joined_at = joined_at - interval '1 second'" },
  ],
  ["the joined_at it had", { set: "joined_at = joined_at" }],
  [
    "a transaction begun before the channel was created",
    { set: "joined_at = now()", early: true },
  ],
  ["a role update 2.2 s later", { set: "joined_at = now()", roleUpdate: true }],
];

it.each(REJOINS)(
  "catches up a member who stayed connected while leaving and rejoining during a lost membership lane, rejoined with %s",
  async (_, rejoin) => {
    const early = rejoin.early ? await pool.connect() : undefined;
    try {
      await early?.query("BEGIN");
      await early?.query("SELECT now()");
      const id = await channel(["alice", "bob"]);
      const [alice, bob] = await Promise.all(["alice", "bob"].map(connect));
      expect(proxy.freezeConnectionsListeningTo(MEMBERSHIP_TOPIC)).toBe(1);
      await sql(
        "UPDATE channel_participants SET left_at = now() WHERE channel_id = $1 AND user_id = 'bob'",
        [id],
      );
      // The departure reaches bob's authorization on the control lane, which
      // is then held, so the rejoin does not.
      await waitForFrame(
        bob!.ws,
        (frame) =>
          frame["type"] === "channel.capabilities" &&
          frame["channel_id"] === id &&
          Array.isArray(frame["capabilities"]) &&
          frame["capabilities"].length === 0,
        "the departure on the control lane",
        4000,
      );
      expect(proxy.freezeConnectionsListeningTo("kithwire_control")).toBe(1);
      const rejoinSql = `UPDATE channel_participants SET left_at = NULL, ${rejoin.set}, role = 'rejoined' WHERE channel_id = $1 AND user_id = 'bob'`;
      if (early) {
        await early.query(rejoinSql, [id]);
        await early.query("COMMIT");
      } else await sql(rejoinSql, [id]);
      // Sent after the rejoin, on a live message shard: bob is refused it.
      const missed = "sent after the rejoin";
      expect(await send(alice!, id, missed)).toMatchObject({
        type: "message.ack",
      });
      await waitIn(alice!, "message.new", id, { content: missed });
      if (rejoin.roleUpdate) {
        // Past the catch-up overlap: had it moved joined_at, the message
        // would fall outside the window.
        await new Promise((resolve) => setTimeout(resolve, 2200));
        await sql(
          "UPDATE channel_participants SET joined_at = now(), role = 'updated' WHERE channel_id = $1 AND user_id = 'bob'",
          [id],
        );
      }
      const catchUps = proxy.statementsContaining(CATCH_UP_QUERY);
      expect(proxy.closeConnectionsListeningTo(MEMBERSHIP_TOPIC)).toBe(1);
      await waitIn(bob!, "participant.joined", id, {
        user_id: "bob",
        role: rejoin.roleUpdate ? "updated" : "rejoined",
      });
      proxy.thawOpenConnections();
      await waitIn(bob!, "message.new", id, { content: missed });
      expect(proxy.statementsContaining(CATCH_UP_QUERY)).toBe(catchUps + 1);
      await send(alice!, id, "after recovery");
      await waitIn(bob!, "message.new", id, { content: "after recovery" });
      // The copy waited for left the inbox; no second one followed.
      expect(
        received(bob!.ws, "message.new").filter((f) => f["content"] === missed),
      ).toEqual([]);
      expect(bob!.closes).toEqual([]);
    } finally {
      await early?.query("ROLLBACK");
      early?.release();
    }
  },
  20_000,
);
