import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adminFetch } from "./helpers/admin-auth";
import { getSharedFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT, provisionUsers } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";

interface ListedChannel {
  id: string;
  type: string;
  status: "active" | "ended" | "archived";
  metadata: Record<string, unknown>;
  participants: Array<{
    user_id: string;
    role: string;
    nickname?: string;
    profile_url?: string;
  }>;
  participant_count: number;
  my_capabilities?: string[];
  last_activity_at: string;
  last_message: {
    id: number;
    sender_id: string;
    type: string;
    content: string | null;
    is_deleted: boolean;
    sender?: { userId: string; nickname: string; profileUrl?: string };
    attachments: Array<{
      id: number;
      storage_key: string;
      file_name: string;
      mime_type: string;
      file_size: number;
      url?: string;
    }>;
  } | null;
  last_read_msg_id: number | null;
  unread_count: number;
  unread_count_capped: boolean;
}

interface ChannelListPage {
  channels: ListedChannel[];
  next_cursor: string | null;
}

interface UnreadSummary {
  unread_channels: number;
  unread_messages: number;
  capped: boolean;
}

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
});

beforeEach(async () => {
  await resetDatabase();
});

const call = async (
  userId: string,
  method: string,
  path: string,
  opts: { body?: unknown; app?: string } = {},
) => {
  const token = await generateTestJWT(userId, opts.app ?? "default");
  return fetch(`${gateway.httpUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
};

const sendMsg = async (
  userId: string,
  channelId: string,
  content: string,
  opts: { app?: string } = {},
) => {
  const res = await call(userId, "POST", `/channels/${channelId}/messages`, {
    ...opts,
    body: { content, client_msg_id: randomUUID() },
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: number; created_at: string };
};

describe("End-user channel list & unread summary", () => {
  it("lists channels ordered by last activity with exact unread counts, profiles, and read receipt updates", async () => {
    const pool = getSharedFixturePool();
    await provisionUsers(["alice", "bob", "carol"]);
    await pool.query(
      `UPDATE users SET nickname = 'Bob Builder', profile_url = 'https://cdn.example/bob.png'
       WHERE application_id = 'default' AND id = 'bob'`,
    );

    const chOld = await createChannel(gateway.httpUrl, [
      { user_id: "alice", role: "member" },
      { user_id: "bob", role: "member" },
    ]);
    await sendMsg("bob", chOld.id, "first from bob");
    const msg2 = await sendMsg("bob", chOld.id, "second from bob");
    // Own message must not count as unread for alice.
    await sendMsg("alice", chOld.id, "reply from alice");

    // Brand new channel with no messages created AFTER chOld's messages should
    // sort above chOld by created_at.
    const chEmpty = await createChannel(gateway.httpUrl, [
      { user_id: "alice", role: "member" },
      { user_id: "carol", role: "member" },
    ]);

    // Channel where alice is NOT a participant must never appear.
    await createChannel(gateway.httpUrl, [
      { user_id: "bob", role: "member" },
      { user_id: "carol", role: "member" },
    ]);

    const res = await call("alice", "GET", "/channels");
    expect(res.status).toBe(200);
    const body = (await res.json()) as ChannelListPage;
    expect(body.next_cursor).toBeNull();
    expect(body.channels.map((c) => c.id)).toEqual([chEmpty.id, chOld.id]);

    const emptySummary = body.channels[0]!;
    expect(emptySummary.last_message).toBeNull();
    expect(emptySummary.last_read_msg_id).toBeNull();
    expect(emptySummary.unread_count).toBe(0);
    expect(emptySummary.unread_count_capped).toBe(false);
    expect(emptySummary.participant_count).toBe(2);
    // Non-self member comes first in preview participants.
    expect(emptySummary.participants[0]!.user_id).toBe("carol");

    const oldSummary = body.channels[1]!;
    expect(oldSummary.unread_count).toBe(2);
    expect(oldSummary.unread_count_capped).toBe(false);
    expect(oldSummary.last_message?.content).toBe("reply from alice");
    expect(oldSummary.last_message?.sender?.userId).toBe("alice");
    expect(oldSummary.participants[0]).toMatchObject({
      user_id: "bob",
      nickname: "Bob Builder",
      profile_url: "https://cdn.example/bob.png",
    });

    // Unread summary endpoint agrees.
    const unreadBefore = await call("alice", "GET", "/channels/unread");
    expect(unreadBefore.status).toBe(200);
    expect((await unreadBefore.json()) as UnreadSummary).toEqual({
      unread_channels: 1,
      unread_messages: 2,
      capped: false,
    });

    // Advance read receipt through msg2 -> unread drops to 0.
    const markRes = await call("alice", "POST", `/channels/${chOld.id}/read`, {
      body: { last_read_msg_id: msg2.id },
    });
    expect(markRes.status).toBe(200);

    const afterRead = (await (
      await call("alice", "GET", "/channels")
    ).json()) as ChannelListPage;
    const oldAfter = afterRead.channels.find((c) => c.id === chOld.id)!;
    expect(oldAfter.unread_count).toBe(0);
    expect(oldAfter.last_read_msg_id).toBe(msg2.id);

    const unreadAfter = (await (
      await call("alice", "GET", "/channels/unread")
    ).json()) as UnreadSummary;
    expect(unreadAfter).toEqual({
      unread_channels: 0,
      unread_messages: 0,
      capped: false,
    });
  });

  it("ignores system messages, deleted messages, pre-join messages, and left channels", async () => {
    const pool = getSharedFixturePool();
    await provisionUsers(["alice", "bob", "carol"]);

    const ch = await createChannel(gateway.httpUrl, [
      { user_id: "bob", role: "member" },
    ]);
    // Pre-join message from bob (backdated clearly before alice joins).
    const preJoin = await sendMsg("bob", ch.id, "before alice joined");
    await pool.query(
      `UPDATE messages SET created_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
      [preJoin.id],
    );

    // Add alice now.
    const addRes = await call(
      "bob",
      "POST",
      `/channels/${ch.id}/participants`,
      {
        body: { user_id: "alice", role: "member" },
      },
    );
    expect(addRes.status).toBe(201);

    // System message after join must not count as unread.
    await pool.query(
      `INSERT INTO messages (channel_id, sender_id, type, content, metadata, client_msg_id)
       VALUES ($1, 'bob', 'system', 'alice joined', '{}'::jsonb, $2)`,
      [ch.id, randomUUID()],
    );

    // Normal message + deleted message + visible_to hidden message after join.
    const kept = await sendMsg("bob", ch.id, "visible message");
    const hiddenRes = await call("bob", "POST", `/channels/${ch.id}/messages`, {
      body: {
        content: "secret for carol only",
        metadata: { visible_to: ["carol"] },
        client_msg_id: randomUUID(),
      },
    });
    expect(hiddenRes.status).toBe(201);
    const deleted = await sendMsg("bob", ch.id, "will be deleted");
    const delRes = await call(
      "bob",
      "DELETE",
      `/channels/${ch.id}/messages/${deleted.id}`,
    );
    expect(delRes.status).toBe(204);

    const listRes = await call("alice", "GET", "/channels");
    expect(listRes.status).toBe(200);
    const body = (await listRes.json()) as ChannelListPage;
    expect(body.channels).toHaveLength(1);
    // Both deleted and visible_to-excluded messages are ignored for unread and preview.
    expect(body.channels[0]!.unread_count).toBe(1);
    expect(body.channels[0]!.last_message?.id).toBe(kept.id);
    expect(body.channels[0]!.last_message?.content).toBe("visible message");
    const unreadRes = await call("alice", "GET", "/channels/unread");
    expect((await unreadRes.json()) as UnreadSummary).toEqual({
      unread_channels: 1,
      unread_messages: 1,
      capped: false,
    });

    // Removing alice excludes the channel immediately.
    const removeRes = await call(
      "bob",
      "DELETE",
      `/channels/${ch.id}/participants/alice`,
    );
    expect(removeRes.status).toBe(204);

    const afterLeave = (await (
      await call("alice", "GET", "/channels")
    ).json()) as ChannelListPage;
    expect(afterLeave.channels).toHaveLength(0);
  });

  it("caps per-channel unread at 99, caps preview participants at 10, and omits S3 URLs on attachments", async () => {
    const pool = getSharedFixturePool();
    const members = Array.from({ length: 12 }, (_, i) => `user-${i}`);
    await provisionUsers(members);

    const ch = await createChannel(
      gateway.httpUrl,
      members.slice(0, 10).map((u) => ({ user_id: u, role: "member" })),
    );
    for (const extra of members.slice(10)) {
      const res = await call(
        "user-0",
        "POST",
        `/channels/${ch.id}/participants`,
        { body: { user_id: extra, role: "member" } },
      );
      expect(res.status).toBe(201);
    }

    // Insert 105 messages from user-1 directly in SQL for speed.
    await pool.query(
      `INSERT INTO messages (channel_id, sender_id, type, content, metadata, client_msg_id)
       SELECT $1, 'user-1', 'text', 'msg ' || g, '{}'::jsonb, gen_random_uuid()
       FROM generate_series(1, 105) AS g`,
      [ch.id],
    );
    // Attach a file row to the latest message to verify metadata without presigned URL.
    const latest = await pool.query<{ id: string }>(
      `SELECT id FROM messages WHERE channel_id = $1 ORDER BY id DESC LIMIT 1`,
      [ch.id],
    );
    await pool.query(
      `INSERT INTO attachments (message_id, storage_key, file_name, mime_type, file_size)
       VALUES ($1, 'default/ch/sample.pdf', 'report.pdf', 'application/pdf', 4096)`,
      [latest.rows[0]!.id],
    );

    const res = await call("user-0", "GET", "/channels");
    expect(res.status).toBe(200);
    const body = (await res.json()) as ChannelListPage;
    expect(body.channels).toHaveLength(1);
    const item = body.channels[0]!;
    expect(item.unread_count).toBe(99);
    expect(item.unread_count_capped).toBe(true);
    expect(item.participant_count).toBe(12);
    expect(item.participants).toHaveLength(10);
    expect(item.participants.some((p) => p.user_id === "user-0")).toBe(false);
    expect(item.last_message?.attachments).toHaveLength(1);
    expect(item.last_message?.attachments[0]).toMatchObject({
      file_name: "report.pdf",
      mime_type: "application/pdf",
      file_size: 4096,
    });
    expect("url" in item.last_message!.attachments[0]!).toBe(false);

    const unread = (await (
      await call("user-0", "GET", "/channels/unread")
    ).json()) as UnreadSummary;
    expect(unread).toEqual({
      unread_channels: 1,
      unread_messages: 99,
      capped: true,
    });
  });

  it("paginates cleanly with keyset cursors, filters by status/type, and rejects invalid cursors or excess query params", async () => {
    await provisionUsers(["alice", "bob"]);
    const createdIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const chRes = await call("alice", "POST", "/channels", {
        body: {
          type: i < 3 ? "direct" : "support",
          participants: [
            { user_id: "alice", role: "member" },
            { user_id: "bob", role: "member" },
          ],
        },
      });
      expect(chRes.status).toBe(201);
      const ch = (await chRes.json()) as { id: string };
      createdIds.push(ch.id);
      await sendMsg("bob", ch.id, `hello ${i}`);
    }
    // End channel 0 so we can test status filtering and capabilities.
    const patchRes = await call(
      "alice",
      "PATCH",
      `/channels/${createdIds[0]}`,
      { body: { status: "ended" } },
    );
    expect(patchRes.status).toBe(200);

    // Walk all 5 channels with limit=2.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const qs = cursor ? `?limit=2&cursor=${cursor}` : "?limit=2";
      const pageRes = await call("alice", "GET", `/channels${qs}`);
      expect(pageRes.status).toBe(200);
      const page = (await pageRes.json()) as ChannelListPage;
      seen.push(...page.channels.map((c) => c.id));
      cursor = page.next_cursor;
    } while (cursor !== null);

    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    // Most recently active first: createdIds[4] down to createdIds[0].
    expect(seen).toEqual([...createdIds].reverse());

    // Filter by type=support -> 2 channels.
    const supportPage = (await (
      await call("alice", "GET", "/channels?type=support")
    ).json()) as ChannelListPage;
    expect(supportPage.channels.map((c) => c.id)).toEqual([
      createdIds[4],
      createdIds[3],
    ]);

    // Filter by status=ended -> 1 channel, capabilities only channel.read.
    const endedPage = (await (
      await call("alice", "GET", "/channels?status=ended")
    ).json()) as ChannelListPage;
    expect(endedPage.channels.map((c) => c.id)).toEqual([createdIds[0]]);
    expect(endedPage.channels[0]!.my_capabilities).toEqual(["channel.read"]);

    // Unread summary respects filters.
    const supportUnread = (await (
      await call("alice", "GET", "/channels/unread?type=support")
    ).json()) as UnreadSummary;
    expect(supportUnread).toEqual({
      unread_channels: 2,
      unread_messages: 2,
      capped: false,
    });

    // Invalid cursor -> 400; unknown query param -> 400.
    expect(
      (await call("alice", "GET", "/channels?cursor=not-valid")).status,
    ).toBe(400);
    expect((await call("alice", "GET", "/channels?bogus=1")).status).toBe(400);
    expect((await call("alice", "GET", "/channels?limit=51")).status).toBe(400);
  });

  it("enforces application isolation and policy controls (channel.list and channel.read)", async () => {
    const pool = getSharedFixturePool();
    await provisionUsers(["alice", "bob"]);
    await pool.query(
      `INSERT INTO applications (id, name, policy)
       VALUES ('other-app', 'Other App', $1::jsonb)`,
      [JSON.stringify({ preset: "collaborative" })],
    );
    await provisionUsers(["alice", "bob"], "other-app");

    const defaultCh = await createChannel(gateway.httpUrl, [
      { user_id: "alice", role: "member" },
      { user_id: "bob", role: "member" },
    ]);
    await sendMsg("bob", defaultCh.id, "in default app");

    // Create channel in other-app for the same user_id "alice".
    const otherCreate = await call("alice", "POST", "/channels", {
      app: "other-app",
      body: {
        type: "direct",
        participants: [
          { user_id: "alice", role: "member" },
          { user_id: "bob", role: "member" },
        ],
      },
    });
    expect(otherCreate.status).toBe(201);
    const otherCh = (await otherCreate.json()) as { id: string };
    await sendMsg("bob", otherCh.id, "in other app", { app: "other-app" });

    // Default app session sees ONLY defaultCh.
    const defaultList = (await (
      await call("alice", "GET", "/channels")
    ).json()) as ChannelListPage;
    expect(defaultList.channels.map((c) => c.id)).toEqual([defaultCh.id]);
    // Per-channel my_capabilities never emits application-scoped channel.list
    // so released 0.2.0 clients keep accepting channel responses.
    expect(defaultList.channels[0]!.my_capabilities).not.toContain(
      "channel.list",
    );
    const singleCh = (await (
      await call("alice", "GET", `/channels/${defaultCh.id}`)
    ).json()) as { my_capabilities?: string[] };
    expect(singleCh.my_capabilities).not.toContain("channel.list");

    // Denying channel.list returns 403 for both /channels and /channels/unread.
    const denyListRes = await adminFetch(
      gateway.httpUrl,
      "PUT",
      "/admin/v1/applications/default/policy",
      {
        preset: "server_managed",
        deny: { member: ["channel.list"] },
      },
    );
    expect(denyListRes.status).toBe(200);
    expect((await call("alice", "GET", "/channels")).status).toBe(403);
    expect((await call("alice", "GET", "/channels/unread")).status).toBe(403);

    // Denying channel.read for plain members (while admins keep channel.read):
    const denyMemberReadRes = await adminFetch(
      gateway.httpUrl,
      "PUT",
      "/admin/v1/applications/default/policy",
      {
        preset: "collaborative",
        deny: { member: ["channel.read"] },
      },
    );
    expect(denyMemberReadRes.status).toBe(200);
    const bobAdminRes = await call("bob", "POST", "/channels", {
      body: {
        type: "direct",
        participants: [
          { user_id: "bob", role: "member" },
          { user_id: "alice", role: "member" },
        ],
      },
    });
    expect(bobAdminRes.status).toBe(201);
    const bobAdminCh = (await bobAdminRes.json()) as { id: string };
    await sendMsg("bob", bobAdminCh.id, "alice cannot read this");

    // alice is admin of defaultCh (creator) and plain member of bobAdminCh ->
    // sees ONLY defaultCh and unread count excludes bobAdminCh.
    const restrictedList = (await (
      await call("alice", "GET", "/channels")
    ).json()) as ChannelListPage;
    expect(restrictedList.channels.map((c) => c.id)).toEqual([defaultCh.id]);

    const restrictedUnread = (await (
      await call("alice", "GET", "/channels/unread")
    ).json()) as UnreadSummary;
    expect(restrictedUnread).toEqual({
      unread_channels: 1,
      unread_messages: 1,
      capped: false,
    });

    // Denying channel.read for both member and admin -> empty list & 0 unread.
    const denyAllReadRes = await adminFetch(
      gateway.httpUrl,
      "PUT",
      "/admin/v1/applications/default/policy",
      {
        preset: "collaborative",
        deny: { member: ["channel.read"], admin: ["channel.read"] },
      },
    );
    expect(denyAllReadRes.status).toBe(200);
    const emptyList = (await (
      await call("alice", "GET", "/channels")
    ).json()) as ChannelListPage;
    expect(emptyList.channels).toEqual([]);
    const zeroUnread = (await (
      await call("alice", "GET", "/channels/unread")
    ).json()) as UnreadSummary;
    expect(zeroUnread).toEqual({
      unread_channels: 0,
      unread_messages: 0,
      capped: false,
    });
  });

  it("ranks the 1,000-channel unread summary window by latest visible non-deleted message", async () => {
    const pool = getSharedFixturePool();
    await provisionUsers(["alice", "bob"]);

    // 1 channel with a visible unread message (older than the 1,000 hidden messages below).
    const visibleCh = await createChannel(gateway.httpUrl, [
      { user_id: "alice", role: "member" },
      { user_id: "bob", role: "member" },
    ]);
    await sendMsg("bob", visibleCh.id, "visible unread");

    // 1,000 older-created channels whose ONLY message is newer but hidden from alice
    // via metadata.visible_to = ["bob"]. Using bulk SQL for speed.
    await pool.query(
      `WITH created AS (
         INSERT INTO channels (id, application_id, type, status, metadata, created_at, updated_at)
         SELECT
           gen_random_uuid(),
           'default',
           'direct',
           'active',
           '{}'::jsonb,
           NOW() - INTERVAL '2 hours' - (g * INTERVAL '1 second'),
           NOW() - INTERVAL '2 hours' - (g * INTERVAL '1 second')
         FROM generate_series(1, 1000) AS g
         RETURNING id
       ),
       parts AS (
         INSERT INTO channel_participants (channel_id, application_id, user_id, role, is_admin, metadata, joined_at)
         SELECT c.id, 'default', u.uid, 'member', FALSE, '{}'::jsonb, NOW() - INTERVAL '3 hours'
         FROM created c
         CROSS JOIN (VALUES ('alice'), ('bob')) AS u(uid)
         RETURNING channel_id
       ),
       msgs AS (
         INSERT INTO messages (channel_id, sender_id, type, content, metadata, client_msg_id, created_at, updated_at)
         SELECT
           c.id,
           'bob',
           'text',
           'hidden for bob only',
           '{"visible_to":["bob"]}'::jsonb,
           gen_random_uuid(),
           NOW() + INTERVAL '1 minute',
           NOW() + INTERVAL '1 minute'
         FROM created c
         RETURNING channel_id, created_at
       )
       INSERT INTO channel_activity (channel_id, application_id, last_message_at)
       SELECT channel_id, 'default', created_at FROM msgs
       ON CONFLICT (channel_id) DO UPDATE SET last_message_at = EXCLUDED.last_message_at`,
    );

    const listRes = await call("alice", "GET", "/channels?limit=1");
    expect(listRes.status).toBe(200);
    const listPage = (await listRes.json()) as ChannelListPage;
    expect(listPage.channels).toHaveLength(1);
    expect(listPage.channels[0]!.id).toBe(visibleCh.id);
    expect(listPage.channels[0]!.unread_count).toBe(1);

    // /channels/unread must rank with the exact same visible non-deleted activity window
    // so the 1 visible unread channel is NOT pushed out of the 1,000-channel window.
    const unreadRes = await call("alice", "GET", "/channels/unread");
    expect(unreadRes.status).toBe(200);
    expect((await unreadRes.json()) as UnreadSummary).toEqual({
      unread_channels: 1,
      unread_messages: 1,
      capped: true,
    });
  });
});
