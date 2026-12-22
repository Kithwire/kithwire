import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminPath, adminRequest } from "../helpers/admin-auth";
import {
  createFixturePool,
  DATABASE_URL,
  resetDatabase,
} from "../helpers/database";
import { fixtureBody } from "../helpers/fixture-body";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import { consoleFetch, signedInOperator } from "../helpers/operators";
import { createChannel } from "../helpers/rest-channels";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "../helpers/ws-client";

// The role `kithwire db:gateway-role` makes for a deployed gateway
// (scripts/gateway-role.ts): what it may and may not do in a migrated
// database, and a real gateway running as it. TEST_DATABASE_URL is the role
// that migrates here, as POSTGRES_USER is in deploy/docker-compose.yml.
const ROLE = `kithwire_gateway_test_${randomBytes(4).toString("hex")}`;
const PROBE_TABLE = `${ROLE}_later`;
const DENIED = "42501";
const script = fileURLToPath(
  new URL("../../scripts/gateway-role.ts", import.meta.url),
);
const password = () => randomBytes(24).toString("hex");

const urlAs = (role: string, secret: string) => {
  const url = new URL(DATABASE_URL);
  url.username = role;
  url.password = secret;
  return url.href;
};
const provision = (gatewayUrl: string) =>
  spawnSync(process.execPath, ["--import", "tsx", script], {
    env: {
      ...process.env,
      DATABASE_URL,
      GATEWAY_DATABASE_URL: gatewayUrl,
    },
    encoding: "utf8",
  });

async function as<T>(url: string, work: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
const codeOf = (url: string, statement: string) =>
  as(url, (client) =>
    client.query(statement).then(
      () => "allowed",
      (error: { code?: string }) => error.code,
    ),
  );

let owner: pg.Pool;
let secret = password();
let roleUrl = urlAs(ROLE, secret);

beforeAll(async () => {
  await resetDatabase();
  owner = createFixturePool();
}, 15_000);

afterAll(async () => {
  await owner.query(`DROP TABLE IF EXISTS ${PROBE_TABLE}`);
  const roles = await owner.query(
    "SELECT rolname FROM pg_roles WHERE rolname LIKE $1",
    [`${ROLE}%`],
  );
  for (const { rolname } of roles.rows) {
    await owner.query(`DROP OWNED BY ${rolname}`);
    await owner.query(`DROP ROLE ${rolname}`);
  }
  await owner.end();
}, 15_000);

describe("the gateway's Postgres role", () => {
  it("is created with a login and nothing else", async () => {
    const result = provision(roleUrl);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout + result.stderr).not.toContain(secret);
    const { rows } = await owner.query(
      `SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
              (SELECT count(*)::int FROM pg_class WHERE relowner = pg_roles.oid) AS owned,
              (SELECT count(*)::int FROM pg_auth_members WHERE member = pg_roles.oid) AS memberships,
              (SELECT rolpassword FROM pg_authid WHERE rolname = pg_roles.rolname) AS stored
       FROM pg_roles WHERE rolname = $1`,
      [ROLE],
    );
    const { stored, ...role } = rows[0];
    expect(role).toEqual({
      rolcanlogin: true,
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
      owned: 0,
      memberships: 0,
    });
    expect(stored).toMatch(/^SCRAM-SHA-256\$/);
  });

  it("cannot change the schema, empty a table or touch the migration record", async () => {
    for (const statement of [
      "CREATE TABLE gateway_role_escape (id int)",
      "DROP TABLE messages",
      "ALTER TABLE messages ADD COLUMN escape int",
      "ALTER TABLE messages DISABLE TRIGGER ALL",
      "TRUNCATE messages",
      "CREATE EXTENSION pg_trgm",
      `CREATE ROLE ${ROLE}_escape`,
      "INSERT INTO schema_migrations (name) VALUES ('escape')",
      "DELETE FROM schema_migrations",
    ])
      expect(await codeOf(roleUrl, statement), statement).toBe(DENIED);
    expect(
      await codeOf(roleUrl, "SELECT name FROM schema_migrations LIMIT 1"),
    ).toBe("allowed");
  });

  it("reads and writes a table a later migration creates", async () => {
    await owner.query(
      `CREATE TABLE ${PROBE_TABLE} (id BIGSERIAL PRIMARY KEY, note TEXT NOT NULL)`,
    );
    const notes = await as(roleUrl, async (client) => {
      await client.query(
        `INSERT INTO ${PROBE_TABLE} (note) VALUES ('a'), ('b')`,
      );
      await client.query(
        `UPDATE ${PROBE_TABLE} SET note = 'c' WHERE note = 'a'`,
      );
      await client.query(`DELETE FROM ${PROBE_TABLE} WHERE note = 'b'`);
      return client.query(`SELECT id::int, note FROM ${PROBE_TABLE}`);
    });
    expect(notes.rows).toEqual([{ id: 1, note: "c" }]);
    expect(await codeOf(roleUrl, `DROP TABLE ${PROBE_TABLE}`)).toBe(DENIED);
  });

  it("takes the URL's password on every run", async () => {
    const before = roleUrl;
    secret = password();
    roleUrl = urlAs(ROLE, secret);
    const result = provision(roleUrl);
    expect(result.status, result.stderr).toBe(0);
    await expect(as(before, async () => "signed in")).rejects.toMatchObject({
      code: "28P01",
    });
    expect(await as(roleUrl, async () => "signed in")).toBe("signed in");
  });

  it("refuses the migrating role, and a role that holds more", async () => {
    const migrating = new URL(DATABASE_URL);
    const same = provision(migrating.href);
    expect(same.status).toBe(1);
    expect(same.stderr).toContain("needs a role of its own");

    const privileged = `${ROLE}_createdb`;
    const chosen = password();
    await owner.query(`CREATE ROLE ${privileged} CREATEDB`);
    const refused = provision(urlAs(privileged, chosen));
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("more than a gateway may hold");
    expect(refused.stdout + refused.stderr).not.toContain(chosen);
    const { rows } = await owner.query(
      "SELECT rolcanlogin FROM pg_roles WHERE rolname = $1",
      [privileged],
    );
    expect(rows).toEqual([{ rolcanlogin: false }]);
  });
});

describe("a gateway connecting as that role", () => {
  const ALICE = "role-alice";
  const BOB = "role-bob";
  const BODY = "Kithwire gateway role fixture";
  let gateway: TestGateway;
  let channelId: string;

  const headers = async (userId: string) => ({
    Authorization: `Bearer ${await generateTestJWT(userId)}`,
    "Content-Type": "application/json",
  });
  const post = async (path: string, body: Record<string, unknown>) =>
    fetch(`${gateway.httpUrl}${path}`, {
      method: "POST",
      headers: await headers(ALICE),
      body: await fixtureBody(body),
    });
  const connect = async (userId: string) => {
    const socket = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT(userId),
    );
    await waitForMessage(socket, "connection.established");
    return socket;
  };

  beforeAll(async () => {
    gateway = await startTestGateway({ databaseUrl: roleUrl });
    const session = await as(roleUrl, (client) =>
      client.query("SELECT current_user AS role"),
    );
    expect(session.rows).toEqual([{ role: ROLE }]);
    channelId = (
      await createChannel(gateway.httpUrl, [
        { user_id: ALICE, role: "admin" },
        { user_id: BOB, role: "member" },
      ])
    ).id;
  }, 15_000);

  afterAll(async () => {
    await gateway?.stop();
  }, 15_000);

  it("is ready: both pools and every LISTEN lane", async () => {
    const ready = await fetch(`${gateway.httpUrl}/ready`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: "ready" });
  });

  it("sends, delivers, edits, marks read, finds and deletes a message", async () => {
    const alice = await connect(ALICE);
    const bob = await connect(BOB);
    sendFrame(alice, {
      type: "message.send",
      ref: "send",
      channel_id: channelId,
      msg_type: "text",
      content: "runtime role quokka",
      client_msg_id: randomUUID(),
    });
    const ack = await waitForMessage(alice, "message.ack");
    const delivered = await waitForMessage(bob, "message.new");
    expect(delivered).toMatchObject({
      id: ack["id"],
      content: "runtime role quokka",
      sender_id: ALICE,
    });

    sendFrame(alice, {
      type: "message.update",
      ref: "edit",
      message_id: ack["id"],
      channel_id: channelId,
      content: "runtime role quokka, edited",
    });
    expect(await waitForMessage(bob, "message.updated")).toMatchObject({
      id: ack["id"],
      content: "runtime role quokka, edited",
    });

    sendFrame(bob, {
      type: "read.update",
      channel_id: channelId,
      last_read_msg_id: ack["id"],
    });
    expect(await waitForMessage(alice, "read.updated")).toMatchObject({
      user_id: BOB,
      last_read_msg_id: ack["id"],
    });

    const search = await fetch(
      `${gateway.httpUrl}/channels/${channelId}/messages/search?q=quokka`,
      { headers: await headers(BOB) },
    );
    expect(search.status).toBe(200);
    const found = (await search.json()) as { messages: Array<{ id: unknown }> };
    expect(found.messages.map(({ id }) => id)).toEqual([ack["id"]]);

    sendFrame(alice, {
      type: "message.delete",
      ref: "delete",
      message_id: ack["id"],
      channel_id: channelId,
    });
    expect(await waitForMessage(bob, "message.deleted")).toMatchObject({
      id: ack["id"],
    });
  });

  it("presigns an upload and delivers the file message", async () => {
    const bob = await connect(BOB);
    const file = {
      file_name: "note.pdf",
      mime_type: "application/pdf",
      file_size: Buffer.byteLength(BODY),
    };
    const presigned = await post(`/channels/${channelId}/uploads`, file);
    expect(presigned.status).toBe(201);
    const { upload_url, storage_key } = (await presigned.json()) as {
      upload_url: string;
      storage_key: string;
    };
    const stored = await fetch(upload_url, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      body: BODY,
    });
    expect(stored.status).toBe(200);
    const sent = await post(`/channels/${channelId}/messages`, {
      type: "file",
      content: file.file_name,
      client_msg_id: randomUUID(),
      attachments: [{ storage_key, ...file }],
    });
    expect(sent.status).toBe(201);
    const delivered = (await waitForMessage(bob, "message.new")) as {
      attachments?: Array<{ url: string }>;
    };
    const download = await fetch(delivered.attachments![0]!.url);
    expect(await download.text()).toBe(BODY);
  });

  it("serves the Admin API to an API key and to a signed-in Operator", async () => {
    const user = await adminRequest(
      gateway,
      "PUT",
      adminPath("default", "/users/role-carol"),
      { nickname: "Carol" },
    );
    expect(user.status).toBe(200);
    const session = await adminRequest(
      gateway,
      "POST",
      adminPath("default", "/users/role-carol/session-tokens"),
      { expires_at: Date.now() + 60_000 },
    );
    expect(session.status).toBe(200);

    const operator = await signedInOperator(gateway, owner, { isOwner: true });
    const listed = await consoleFetch(
      gateway,
      operator.cookie,
      "GET",
      adminPath("default", "/channels"),
    );
    expect(listed.status).toBe(200);
    const { items } = (await listed.json()) as { items: Array<{ id: string }> };
    expect(items.map(({ id }) => id)).toEqual([channelId]);
    // An Admin API mutation and its audit row, both written by the gateway.
    const audited = await owner.query(
      "SELECT count(*)::int AS rows FROM audit_events WHERE application_id = 'default'",
    );
    expect(audited.rows[0].rows).toBeGreaterThan(0);
  });
});
