import { fixtureBody } from "../helpers/fixture-body";
import { createFixturePool, resetDatabase } from "../helpers/database";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type pg from "pg";
import { generateTestJWT } from "../helpers/jwt";
import {
  createTestClient,
  received,
  roundTrip,
  waitForMessage,
  sendFrame,
} from "../helpers/ws-client";

let gateway: TestGateway;
let pool: pg.Pool;

async function authHeader(userId: string) {
  return {
    Authorization: `Bearer ${await generateTestJWT(userId)}`,
    "Content-Type": "application/json",
  };
}

async function createChannel(
  participants: Array<{ user_id: string; role: string }>,
) {
  const res = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: await authHeader(participants[0]!.user_id),
    body: await fixtureBody({ type: "e2e", participants }),
  });
  return (await res.json()) as { id: string };
}

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

describe("E2E WebSocket Flow", () => {
  it("connect → send → receive → disconnect", async () => {
    const ch = await createChannel([
      { user_id: "e2e1", role: "admin" },
      { user_id: "e2e2", role: "member" },
    ]);

    const ws1 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("e2e1"),
    );
    await waitForMessage(ws1, "connection.established");
    const ws2 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("e2e2"),
    );
    await waitForMessage(ws2, "connection.established");

    const clientMsgId = crypto.randomUUID();
    sendFrame(ws1, {
      type: "message.send",
      ref: "r1",
      channel_id: ch.id,
      msg_type: "text",
      content: "E2E hello",
      client_msg_id: clientMsgId,
    });

    const ack = await waitForMessage(ws1, "message.ack");
    expect(ack["id"]).toBeTruthy();

    const newMsg = await waitForMessage(ws2, "message.new");
    expect(newMsg["content"]).toBe("E2E hello");
    expect(newMsg["sender_id"]).toBe("e2e1");

    ws1.close();
    ws2.close();
  });
});

describe("Sync on Reconnect", () => {
  it("sync.request returns missed messages", async () => {
    const ch = await createChannel([{ user_id: "sync1", role: "admin" }]);

    // Insert a message via REST
    await fetch(`${gateway.httpUrl}/channels/${ch.id}/messages`, {
      method: "POST",
      headers: await authHeader("sync1"),
      body: await fixtureBody({
        type: "text",
        content: "Before reconnect",
        client_msg_id: crypto.randomUUID(),
      }),
    });

    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("sync1"),
    );
    await waitForMessage(ws, "connection.established");

    sendFrame(ws, {
      type: "sync.request",
      channels: [{ channel_id: ch.id, last_msg_id: 0 }],
    });
    const resp = await waitForMessage(ws, "sync.response");
    expect(resp["channel_id"]).toBe(ch.id);
    const msgs = resp["messages"] as unknown[];
    expect(msgs.length).toBeGreaterThanOrEqual(1);

    ws.close();
  });
});

describe("Read Receipts", () => {
  it("mark as read → other client receives read.updated", async () => {
    const ch = await createChannel([
      { user_id: "rr1", role: "admin" },
      { user_id: "rr2", role: "member" },
    ]);

    // Send a message to get an id
    const msgRes = await fetch(
      `${gateway.httpUrl}/channels/${ch.id}/messages`,
      {
        method: "POST",
        headers: await authHeader("rr1"),
        body: await fixtureBody({
          type: "text",
          content: "Read me",
          client_msg_id: crypto.randomUUID(),
        }),
      },
    );
    const msg = (await msgRes.json()) as { id: number };

    const ws1 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("rr1"),
    );
    await waitForMessage(ws1, "connection.established");
    const ws2 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("rr2"),
    );
    await waitForMessage(ws2, "connection.established");

    sendFrame(ws2, {
      type: "read.update",
      channel_id: ch.id,
      last_read_msg_id: msg.id,
    });
    const update = await waitForMessage(ws1, "read.updated");
    expect(update["user_id"]).toBe("rr2");
    expect(update["last_read_msg_id"]).toBe(msg.id);

    ws1.close();
    ws2.close();
  });

  it("GET /channels/:id/read returns historical receipts", async () => {
    const ch = await createChannel([
      { user_id: "rrg1", role: "admin" },
      { user_id: "rrg2", role: "member" },
    ]);

    const msgRes = await fetch(
      `${gateway.httpUrl}/channels/${ch.id}/messages`,
      {
        method: "POST",
        headers: await authHeader("rrg1"),
        body: await fixtureBody({
          type: "text",
          content: "Backfill me",
          client_msg_id: crypto.randomUUID(),
        }),
      },
    );
    const msg = (await msgRes.json()) as { id: number };

    // rrg2 marks read via REST (same upsert path)
    const readRes = await fetch(`${gateway.httpUrl}/channels/${ch.id}/read`, {
      method: "POST",
      headers: await authHeader("rrg2"),
      body: await fixtureBody({ last_read_msg_id: msg.id }),
    });
    expect(readRes.status).toBe(200);

    // rrg1 fetches receipts — should see rrg2's entry
    const getRes = await fetch(`${gateway.httpUrl}/channels/${ch.id}/read`, {
      headers: await authHeader("rrg1"),
    });
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as {
      receipts: Array<{ user_id: string; last_read_msg_id: number }>;
    };
    const rrg2 = body.receipts.find((r) => r.user_id === "rrg2");
    expect(rrg2).toBeDefined();
    expect(Number(rrg2!.last_read_msg_id)).toBe(Number(msg.id));
  });

  it("GET /channels/:id/read rejects non-participant", async () => {
    const ch = await createChannel([{ user_id: "rrp1", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/read`, {
      headers: await authHeader("rrp-outsider"),
    });
    expect(res.status).toBe(403);
  });
});

async function postText(channelId: string, userId: string): Promise<number> {
  const res = await fetch(`${gateway.httpUrl}/channels/${channelId}/messages`, {
    method: "POST",
    headers: await authHeader(userId),
    body: await fixtureBody({
      type: "text",
      content: "Read me",
      client_msg_id: crypto.randomUUID(),
    }),
  });
  return ((await res.json()) as { id: number }).id;
}

async function connected(userId: string) {
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(userId),
  );
  await waitForMessage(ws, "connection.established");
  return ws;
}

describe("The reader's own read position", () => {
  it("reaches the reader's own sockets, its other device included, after a WS read", async () => {
    const ch = await createChannel([
      { user_id: "own1", role: "admin" },
      { user_id: "own2", role: "member" },
    ]);
    const id = await postText(ch.id, "own2");
    const phone = await connected("own1");
    const laptop = await connected("own1");
    const peer = await connected("own2");

    sendFrame(phone, {
      type: "read.update",
      channel_id: ch.id,
      last_read_msg_id: id,
    });
    const expected = {
      type: "read.updated",
      channel_id: ch.id,
      user_id: "own1",
      last_read_msg_id: id,
    };
    expect(await waitForMessage(laptop, "read.updated")).toEqual(expected);
    expect(await waitForMessage(phone, "read.updated")).toEqual(expected);
    expect(await waitForMessage(peer, "read.updated")).toEqual(expected);
  });

  it("reaches the reader's sockets after a REST read", async () => {
    const ch = await createChannel([
      { user_id: "ownr1", role: "admin" },
      { user_id: "ownr2", role: "member" },
    ]);
    const id = await postText(ch.id, "ownr2");
    const laptop = await connected("ownr1");

    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/read`, {
      method: "POST",
      headers: await authHeader("ownr1"),
      body: await fixtureBody({ last_read_msg_id: id }),
    });
    expect(res.status).toBe(200);
    expect(await waitForMessage(laptop, "read.updated")).toMatchObject({
      user_id: "ownr1",
      last_read_msg_id: id,
    });
  });

  it("announces nothing for a read that does not advance the stored position", async () => {
    const ch = await createChannel([
      { user_id: "ownb1", role: "admin" },
      { user_id: "ownb2", role: "member" },
    ]);
    const first = await postText(ch.id, "ownb2");
    const second = await postText(ch.id, "ownb2");
    const reader = await connected("ownb1");
    const peer = await connected("ownb2");

    sendFrame(reader, {
      type: "read.update",
      channel_id: ch.id,
      last_read_msg_id: second,
    });
    await waitForMessage(peer, "read.updated");
    await waitForMessage(reader, "read.updated");

    sendFrame(reader, {
      type: "read.update",
      channel_id: ch.id,
      last_read_msg_id: first,
    });
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/read`, {
      method: "POST",
      headers: await authHeader("ownb1"),
      body: await fixtureBody({ last_read_msg_id: second }),
    });
    expect(res.status).toBe(200);
    await roundTrip(reader);
    await roundTrip(peer);
    expect(received(reader, "read.updated")).toEqual([]);
    expect(received(peer, "read.updated")).toEqual([]);
  });

  it("announces nothing for a refused read", async () => {
    const ch = await createChannel([{ user_id: "ownx1", role: "admin" }]);
    const other = await createChannel([{ user_id: "ownx2", role: "admin" }]);
    const foreign = await postText(other.id, "ownx2");
    const reader = await connected("ownx1");

    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/read`, {
      method: "POST",
      headers: await authHeader("ownx1"),
      body: await fixtureBody({ last_read_msg_id: foreign }),
    });
    expect(res.status).toBe(400);
    await roundTrip(reader);
    expect(received(reader, "read.updated")).toEqual([]);
  });
});

describe("Channel participants carry their users' profiles", () => {
  type Body = {
    participants: Array<Record<string, unknown> & { user_id: string }>;
  };
  const byUser = (body: Body) =>
    Object.fromEntries(body.participants.map((p) => [p.user_id, p]));

  it("answers nickname and profile_url from the Application's users on create, get and update", async () => {
    const res = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: await authHeader("prof1"),
      body: await fixtureBody({
        type: "e2e",
        participants: [
          { user_id: "prof1", role: "admin" },
          { user_id: "prof2", role: "member" },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as Body & { id: string };
    expect(byUser(created)["prof2"]).toMatchObject({ nickname: "prof2" });
    expect(byUser(created)["prof2"]).not.toHaveProperty("profile_url");

    await pool.query(
      "UPDATE users SET nickname = 'Ada', profile_url = 'https://img.example/ada.png' WHERE id = 'prof2'",
    );
    const got = (await (
      await fetch(`${gateway.httpUrl}/channels/${created.id}`, {
        headers: await authHeader("prof1"),
      })
    ).json()) as Body;
    expect(byUser(got)["prof2"]).toMatchObject({
      nickname: "Ada",
      profile_url: "https://img.example/ada.png",
    });
    expect(byUser(got)["prof1"]).toMatchObject({ nickname: "prof1" });

    const updated = (await (
      await fetch(`${gateway.httpUrl}/channels/${created.id}`, {
        method: "PATCH",
        headers: await authHeader("prof1"),
        body: await fixtureBody({ metadata: { topic: "x" } }),
      })
    ).json()) as Body;
    expect(byUser(updated)["prof2"]).toMatchObject({ nickname: "Ada" });
  });
});

describe("File Upload", () => {
  it("presigned URL → valid response", async () => {
    const ch = await createChannel([{ user_id: "fu1", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("fu1"),
      body: await fixtureBody({
        file_name: "photo.jpg",
        mime_type: "image/jpeg",
        file_size: 102400,
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["upload_url"]).toBeTruthy();
    expect(body["storage_key"]).toMatch(/channels\/.+\/files\/.+\.jpg/);
  });
});

describe("Input Validation", () => {
  it("rejects content exceeding 5000 chars via WS", async () => {
    const ch = await createChannel([{ user_id: "val1", role: "admin" }]);
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("val1"),
    );
    await waitForMessage(ws, "connection.established");

    sendFrame(ws, {
      type: "message.send",
      ref: "val-ref",
      channel_id: ch.id,
      msg_type: "text",
      content: "x".repeat(5001),
      client_msg_id: crypto.randomUUID(),
    });

    const err = await waitForMessage(ws, "error");
    expect(err["code"]).toBe(4000);
    ws.close();
  });

  it("rejects non-UUID client_msg_id with 4000", async () => {
    const ch = await createChannel([{ user_id: "val-uuid", role: "admin" }]);
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("val-uuid"),
    );
    await waitForMessage(ws, "connection.established");

    sendFrame(ws, {
      type: "message.send",
      ref: "uuid-ref",
      channel_id: ch.id,
      msg_type: "text",
      content: "hi",
      client_msg_id: "not-a-uuid-1234",
    });

    const err = await waitForMessage(ws, "error");
    expect(err["code"]).toBe(4000);
    expect(String(err["message"])).toMatch(/uuid/i);
    ws.close();
  });

  it("rejects content exceeding 5000 chars via REST", async () => {
    const ch = await createChannel([{ user_id: "val2", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/messages`, {
      method: "POST",
      headers: await authHeader("val2"),
      body: await fixtureBody({
        type: "text",
        content: "x".repeat(5001),
        client_msg_id: crypto.randomUUID(),
      }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects metadata exceeding 10KB", async () => {
    const ch = await createChannel([{ user_id: "val3", role: "admin" }]);
    const bigMeta: Record<string, string> = {};
    for (let i = 0; i < 200; i++) bigMeta[`key${i}`] = "x".repeat(60);

    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/messages`, {
      method: "POST",
      headers: await authHeader("val3"),
      body: await fixtureBody({
        type: "text",
        content: "hi",
        client_msg_id: crypto.randomUUID(),
        metadata: bigMeta,
      }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects more than 10 participants", async () => {
    const participants = Array.from({ length: 11 }, (_, i) => ({
      user_id: `p${i}`,
      role: "member",
    }));
    const res = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: await authHeader("p0"),
      body: await fixtureBody({ type: "test", participants }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects file name exceeding 255 chars", async () => {
    const ch = await createChannel([{ user_id: "val4", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("val4"),
      body: await fixtureBody({
        file_name: "a".repeat(256) + ".jpg",
        mime_type: "image/jpeg",
        file_size: 1024,
      }),
    });
    expect(res.status).toBe(400);
  });

  it("duplicate client_msg_id returns 4090 via WS", async () => {
    const ch = await createChannel([{ user_id: "dup1", role: "admin" }]);
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("dup1"),
    );
    await waitForMessage(ws, "connection.established");

    const cmid = crypto.randomUUID();
    sendFrame(ws, {
      type: "message.send",
      ref: "d1",
      channel_id: ch.id,
      msg_type: "text",
      content: "first",
      client_msg_id: cmid,
    });
    await waitForMessage(ws, "message.ack");

    sendFrame(ws, {
      type: "message.send",
      ref: "d2",
      channel_id: ch.id,
      msg_type: "text",
      content: "dup",
      client_msg_id: cmid,
    });
    const err = await waitForMessage(ws, "error");
    expect(err["code"]).toBe(4090);

    ws.close();
  });
});

describe("Message Update and Delete via WS", () => {
  it("message.update broadcasts message.updated", async () => {
    const ch = await createChannel([
      { user_id: "upd1", role: "admin" },
      { user_id: "upd2", role: "member" },
    ]);
    const ws1 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("upd1"),
    );
    await waitForMessage(ws1, "connection.established");
    const ws2 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("upd2"),
    );
    await waitForMessage(ws2, "connection.established");

    // Send message
    sendFrame(ws1, {
      type: "message.send",
      ref: "u1",
      channel_id: ch.id,
      msg_type: "text",
      content: "original",
      client_msg_id: crypto.randomUUID(),
    });
    const ack = await waitForMessage(ws1, "message.ack");

    // Update it
    sendFrame(ws1, {
      type: "message.update",
      ref: "u2",
      channel_id: ch.id,
      message_id: ack["id"],
      content: "edited",
    });
    const updated = await waitForMessage(ws2, "message.updated");
    expect(updated["content"]).toBe("edited");

    ws1.close();
    ws2.close();
  });

  it("message.delete broadcasts message.deleted", async () => {
    const ch = await createChannel([
      { user_id: "del1", role: "admin" },
      { user_id: "del2", role: "member" },
    ]);
    const ws1 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("del1"),
    );
    await waitForMessage(ws1, "connection.established");
    const ws2 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("del2"),
    );
    await waitForMessage(ws2, "connection.established");

    sendFrame(ws1, {
      type: "message.send",
      ref: "x1",
      channel_id: ch.id,
      msg_type: "text",
      content: "delete me",
      client_msg_id: crypto.randomUUID(),
    });
    const ack = await waitForMessage(ws1, "message.ack");

    sendFrame(ws1, {
      type: "message.delete",
      ref: "x2",
      channel_id: ch.id,
      message_id: ack["id"],
    });
    const deleted = await waitForMessage(ws2, "message.deleted");
    expect(deleted["id"]).toBe(ack["id"]);

    ws1.close();
    ws2.close();
  });
});

describe("Edits of deleted messages via WS", () => {
  it("are refused and leave the stored content alone", async () => {
    const ch = await createChannel([{ user_id: "deledit1", role: "admin" }]);
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("deledit1"),
    );
    await waitForMessage(ws, "connection.established");
    sendFrame(ws, {
      type: "message.send",
      ref: "s",
      channel_id: ch.id,
      msg_type: "text",
      content: "secret",
      client_msg_id: crypto.randomUUID(),
    });
    const ack = await waitForMessage(ws, "message.ack");
    sendFrame(ws, {
      type: "message.delete",
      ref: "d",
      channel_id: ch.id,
      message_id: ack["id"],
    });
    await waitForMessage(ws, "message.deleted");

    sendFrame(ws, {
      type: "message.update",
      ref: "u",
      channel_id: ch.id,
      message_id: ack["id"],
      content: "resurrected",
    });

    expect(await waitForMessage(ws, "error")).toMatchObject({ ref: "u" });
    const stored = await pool.query(
      "SELECT content FROM messages WHERE id = $1",
      [ack["id"]],
    );
    expect(stored.rows[0].content).toBe("secret");
  });
});

it("replayed sends identify the original row and do not create a second message", async () => {
  const ch = await createChannel([{ user_id: "replay1", role: "admin" }]);
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("replay1"),
  );
  await waitForMessage(ws, "connection.established");
  const frame = {
    type: "message.send",
    ref: "replay",
    channel_id: ch.id,
    msg_type: "text",
    content: "once",
    client_msg_id: crypto.randomUUID(),
  };
  sendFrame(ws, frame);
  const original = await waitForMessage(ws, "message.ack");
  ws.close();
  const reconnected = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("replay1"),
  );
  await waitForMessage(reconnected, "connection.established");
  sendFrame(reconnected, {
    type: "sync.request",
    channels: [{ channel_id: ch.id, last_msg_id: 0 }],
  });
  sendFrame(reconnected, frame);
  const duplicate = await waitForMessage(reconnected, "error");
  expect(duplicate.code).toBe(4090);
  expect(duplicate.id).toBe(Number(original.id));
  expect(duplicate.created_at).toBe(original.created_at);
  const result = await pool.query(
    "SELECT count(*)::int AS count FROM messages WHERE client_msg_id = $1",
    [frame.client_msg_id],
  );
  expect(result.rows[0].count).toBe(1);
  const sync = await waitForMessage(reconnected, "sync.response");
  expect(sync.messages).toHaveLength(1);
  reconnected.close();
});

it("syncs 20 channels with per-channel pagination and enrichment", async () => {
  const inserted = await pool.query(
    "INSERT INTO channels(application_id,type) SELECT 'default', 'batch-sync' FROM generate_series(1,20) RETURNING id",
  );
  const ids = inserted.rows.map((row) => row.id as string);
  for (let i = 0; i < ids.length; i++) {
    await pool.query(
      `INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id)
      SELECT $1, 'batch-user', 'text', 'message ' || n, gen_random_uuid()
      FROM generate_series(1, $2::int) AS n`,
      [ids[i], i === 19 ? 0 : i % 2 === 0 ? 101 : 100],
    );
  }
  await pool.query(
    `INSERT INTO attachments(message_id,storage_key,file_name,mime_type,file_size)
    SELECT min(id), 'batch/file.pdf', 'file.pdf', 'application/pdf', 10 FROM messages WHERE channel_id = $1`,
    [ids[0]],
  );
  await generateTestJWT("batch-user");
  await pool.query(
    "UPDATE users SET nickname = 'Batch' WHERE application_id='default' AND id='batch-user'",
  );
  await pool.query(
    `INSERT INTO channel_participants(application_id,channel_id,user_id,role)
    SELECT 'default', id, 'batch-user', 'member' FROM channels WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  const batchGateway = await startTestGateway();
  const frames: Array<Record<string, any>> = [];
  try {
    const ws = await createTestClient(
      batchGateway.wsUrl,
      await generateTestJWT("batch-user"),
    );
    await waitForMessage(ws, "connection.established");
    sendFrame(ws, {
      type: "sync.request",
      channels: [...ids.map((channel_id) => ({ channel_id, last_msg_id: 0 }))],
    });
    for (let i = 0; i < ids.length; i++)
      frames.push(await waitForMessage(ws, "sync.response"));
  } finally {
    await batchGateway.stop();
  }
  expect(frames).toHaveLength(20);
  const byChannel = new Map(
    frames.map((frame) => [frame["channel_id"], frame]),
  );
  const [empty, ...filled] = [ids[19]!, ...ids.slice(0, 19)];
  expect(byChannel.get(empty)).toMatchObject({ messages: [], has_more: false });
  for (const [i, id] of filled.entries()) {
    const frame = byChannel.get(id)!;
    expect(frame.messages).toHaveLength(100);
    // Even channels hold 101 messages, odd ones exactly 100.
    expect(frame.has_more).toBe(i % 2 === 0);
    expect(frame.messages[0].sender.nickname).toBe("Batch");
  }
  expect(byChannel.get(ids[0])!.messages[0].attachments[0].url).toContain(
    "X-Amz-Signature",
  );
});
