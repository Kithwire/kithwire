import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { encodeCursor } from "../src/rest/api/admin-pages";
import { adminPath } from "./helpers/admin-auth";
import { type Caller, useConsoleFixture } from "./helpers/admin-console";
import { withFailingAuditWrites } from "./helpers/audit-writes";
import { generateTestJWT } from "./helpers/jwt";
import { createTestClient, waitForMessage } from "./helpers/ws-client";

const fixture = useConsoleFixture();
const { call, ok } = fixture;

let channel: string;
let otherChannel: string;
const sent: number[] = [];
const history = (suffix = "") =>
  adminPath("alpha", `/channels/${channel}/messages${suffix}`);

// The Content reads `actor` has recorded, oldest first.
const contentReads = async (actor: Caller) =>
  (
    await fixture.pool.query(
      "SELECT actor_type, application_id, action, target, decision, request_id FROM audit_events WHERE actor_id = $1 AND action = 'messages.read' ORDER BY id",
      [actor.id],
    )
  ).rows;

// A file `user` uploads to RustFS and sends as a file Message.
const sendFile = async (user: string, channelId: string, body: string) => {
  const token = await generateTestJWT(user, "alpha");
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const base = `${fixture.gateway.httpUrl}/channels/${channelId}`;
  const presigned = await fetch(`${base}/uploads`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      file_name: "note.pdf",
      mime_type: "application/pdf",
      file_size: body.length,
    }),
  });
  expect(presigned.status, await presigned.clone().text()).toBe(201);
  const { upload_url, storage_key } = (await presigned.json()) as {
    upload_url: string;
    storage_key: string;
  };
  const put = await fetch(upload_url, {
    method: "PUT",
    headers: { "Content-Type": "application/pdf" },
    body,
  });
  expect(put.ok).toBe(true);
  const message = await fetch(`${base}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      type: "file",
      content: "note.pdf",
      client_msg_id: randomUUID(),
      attachments: [
        {
          storage_key,
          file_name: "note.pdf",
          mime_type: "application/pdf",
          file_size: body.length,
        },
      ],
    }),
  });
  expect(message.status, await message.clone().text()).toBe(201);
  return (await message.json()) as {
    id: number;
    attachments: Array<{ id: number }>;
  };
};

beforeAll(async () => {
  await fixture.user("alpha", "pat");
  await fixture.user("alpha", "doc");
  await fixture.user("beta", "pat");
  channel = await fixture.channel("alpha", ["pat", "doc"]);
  otherChannel = await fixture.channel("alpha", ["pat"]);
  for (let n = 0; n < 5; n++)
    sent.push(
      (await fixture.send("alpha", n % 2 ? "doc" : "pat", channel, `m${n}`)).id,
    );
});

describe("Message history", () => {
  it("answers the client API's history shape, without download URLs", async () => {
    const key = await fixture.key("alpha", ["messages.read"]);
    const page = await ok(key, "GET", `${history()}?limit=2`);
    expect(page.has_more).toBe(true);
    expect(page.messages.map((m: { id: number }) => m.id)).toEqual(
      sent.slice(-2),
    );
    expect(Object.keys(page.messages[0]).sort()).toEqual([
      "attachments",
      "channel_id",
      "client_msg_id",
      "content",
      "created_at",
      "custom_type",
      "id",
      "is_deleted",
      "metadata",
      "parent_id",
      "sender_id",
      "type",
      "updated_at",
    ]);
    const older = await ok(key, "GET", `${history()}?before=${sent[3]}`);
    expect(older).toMatchObject({ has_more: false });
    expect(older.messages.map((m: { content: string }) => m.content)).toEqual([
      "m0",
      "m1",
      "m2",
    ]);
    const newer = await ok(key, "GET", `${history()}?after=${sent[2]}`);
    expect(newer.messages.map((m: { id: number }) => m.id)).toEqual(
      sent.slice(3),
    );
    expect(
      (await call(key, "GET", `${history()}?before=1&after=2`)).status,
    ).toBe(400);
  });

  it("is a Content read: messages.read is needed, which no role grants without content_read", async () => {
    const roles = ["viewer", "moderator", "manager"] as const;
    for (const role of roles) {
      const without = await fixture.operator([
        { application_id: "alpha", role },
      ]);
      expect((await call(without, "GET", history())).status, role).toBe(403);
      const withRead = await fixture.operator([
        { application_id: "alpha", role, content_read: true },
      ]);
      expect((await call(withRead, "GET", history())).status, role).toBe(200);
    }
    const key = await fixture.key("alpha", ["channels.read"]);
    expect((await call(key, "GET", history())).status).toBe(403);
    // Refusals are audited as such.
    expect(await contentReads(key)).toEqual([
      expect.objectContaining({ action: "messages.read", decision: "deny" }),
    ]);
  });

  it("records a Content read for every actor, whatever page it asks for first", async () => {
    // Each pages straight into the middle, as a script would.
    const cases = [
      {
        caller: await fixture.operator([
          { application_id: "alpha", role: "viewer", content_read: true },
        ]),
        actorType: "operator",
        page: `?after=${sent[1]}&limit=2`,
      },
      {
        caller: await fixture.key("alpha", ["messages.read"]),
        actorType: "api_key",
        page: `?before=${sent[3]}&limit=2`,
      },
    ];
    for (const { caller, actorType, page } of cases) {
      await ok(caller, "GET", `${history()}${page}`, undefined, {
        "x-request-id": `read-${actorType}`,
      });
      expect(await contentReads(caller)).toEqual([
        {
          actor_type: actorType,
          application_id: "alpha",
          action: "messages.read",
          target: { channel_id: channel },
          decision: "allow",
          request_id: `read-${actorType}`,
        },
      ]);
    }
  });

  it("records one row per actor and Channel within ten minutes, and a new one after", async () => {
    const key = await fixture.key("alpha", ["messages.read"]);
    const other = await fixture.key("alpha", ["messages.read"]);
    await ok(key, "GET", history());
    await ok(key, "GET", `${history()}?before=${sent[3]}`);
    await ok(key, "GET", `${history()}?after=${sent[1]}`);
    await ok(key, "GET", history());
    expect(await contentReads(key)).toHaveLength(1);
    // Another Channel, or another actor, is another Content read.
    await ok(
      key,
      "GET",
      adminPath("alpha", `/channels/${otherChannel}/messages`),
    );
    await ok(other, "GET", history());
    expect((await contentReads(key)).map((read) => read.target)).toEqual([
      { channel_id: channel },
      { channel_id: otherChannel },
    ]);
    expect(await contentReads(other)).toHaveLength(1);
    // Ten minutes on (by the database clock), the same read records again.
    await fixture.pool.query(
      "UPDATE audit_events SET at = at - INTERVAL '10 minutes 1 second' WHERE actor_id = $1",
      [key.id],
    );
    await ok(key, "GET", history());
    expect((await contentReads(key)).map((read) => read.target)).toEqual([
      { channel_id: channel },
      { channel_id: otherChannel },
      { channel_id: channel },
    ]);
  });

  it("refuses the read when its Content read cannot be recorded, while other reads answer", async () => {
    const operator = await fixture.operator([
      { application_id: "alpha", role: "viewer", content_read: true },
    ]);
    const key = await fixture.key("alpha", ["messages.read", "channels.read"]);
    await withFailingAuditWrites(fixture.pool, async () => {
      for (const caller of [operator, key])
        expect(
          await call(caller, "GET", `${history()}?before=${sent[4]}`),
        ).toEqual({ status: 500, body: { error: "Internal server error" } });
      expect(
        (await call(key, "GET", adminPath("alpha", "/channels"))).status,
      ).toBe(200);
    });
    expect(await contentReads(operator)).toEqual([]);
    expect(await contentReads(key)).toEqual([]);
  });

  it("records nothing for a Channel outside the Application", async () => {
    const key = await fixture.key("alpha", ["messages.read"]);
    const betaChannel = await fixture.channel("beta", ["pat"]);
    expect(
      (
        await call(
          key,
          "GET",
          adminPath("alpha", `/channels/${betaChannel}/messages`),
        )
      ).status,
    ).toBe(404);
    expect(await contentReads(key)).toEqual([]);
  });
});

describe("attachments", () => {
  it("are listed with their id and opened through a short-lived URL, each open a Content read", async () => {
    const contents = "hello kithwire";
    const file = await sendFile("pat", otherChannel, contents);
    const operator = await fixture.operator([
      { application_id: "alpha", role: "viewer", content_read: true },
    ]);
    const key = await fixture.key("alpha", ["messages.read"]);
    const page = await ok(
      operator,
      "GET",
      adminPath("alpha", `/channels/${otherChannel}/messages`),
    );
    const listed = page.messages.find((m: { id: number }) => m.id === file.id);
    expect(listed.attachments).toEqual([
      {
        id: file.attachments[0]!.id,
        message_id: file.id,
        storage_key: expect.any(String),
        file_name: "note.pdf",
        mime_type: "application/pdf",
        file_size: Buffer.byteLength(contents),
        thumbnail_key: null,
        created_at: expect.any(String),
      },
    ]);
    const urlPath = adminPath(
      "alpha",
      `/channels/${otherChannel}/attachments/${file.attachments[0]!.id}/url`,
    );
    const before = Date.now();
    for (const caller of [operator, key]) {
      const opened = await ok(caller, "GET", urlPath);
      const expires = Date.parse(opened.expires_at);
      expect(expires).toBeGreaterThanOrEqual(before + 299_000);
      expect(expires).toBeLessThanOrEqual(Date.now() + 300_000);
      expect(new URL(opened.url).searchParams.get("X-Amz-Expires")).toBe("300");
      const download = await fetch(opened.url);
      expect(download.status).toBe(200);
      expect(await download.text()).toBe(contents);
    }
    const target = {
      channel_id: otherChannel,
      attachment_id: String(file.attachments[0]!.id),
    };
    // The Operator also read the Channel's history to find the file.
    expect(await contentReads(operator)).toEqual([
      expect.objectContaining({ target: { channel_id: otherChannel } }),
      expect.objectContaining({ target }),
    ]);
    expect(await contentReads(key)).toEqual([
      expect.objectContaining({ target }),
    ]);
  });

  it("record one Content read per actor and attachment within ten minutes", async () => {
    const first = await sendFile("pat", otherChannel, "first");
    const second = await sendFile("pat", otherChannel, "second");
    const key = await fixture.key("alpha", ["messages.read"]);
    const urlOf = (file: { attachments: Array<{ id: number }> }) =>
      adminPath(
        "alpha",
        `/channels/${otherChannel}/attachments/${file.attachments[0]!.id}/url`,
      );
    await ok(key, "GET", urlOf(first));
    await ok(key, "GET", urlOf(first));
    await ok(key, "GET", urlOf(second));
    expect((await contentReads(key)).map((read) => read.target)).toEqual([
      {
        channel_id: otherChannel,
        attachment_id: String(first.attachments[0]!.id),
      },
      {
        channel_id: otherChannel,
        attachment_id: String(second.attachments[0]!.id),
      },
    ]);
    const fresh = await fixture.key("alpha", ["messages.read"]);
    await withFailingAuditWrites(fixture.pool, async () => {
      expect(await call(fresh, "GET", urlOf(first))).toEqual({
        status: 500,
        body: { error: "Internal server error" },
      });
    });
  });

  it("are not found through another Channel, and need messages.read", async () => {
    const file = await sendFile("pat", otherChannel, "elsewhere");
    const key = await fixture.key("alpha", ["messages.read"]);
    const attachment = file.attachments[0]!.id;
    expect(
      (
        await call(
          key,
          "GET",
          adminPath(
            "alpha",
            `/channels/${channel}/attachments/${attachment}/url`,
          ),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await call(
          key,
          "GET",
          adminPath(
            "alpha",
            `/channels/${otherChannel}/attachments/999999999/url`,
          ),
        )
      ).status,
    ).toBe(404);
    expect(await contentReads(key)).toEqual([]);
    const reader = await fixture.operator([
      { application_id: "alpha", role: "manager" },
    ]);
    expect(
      (
        await call(
          reader,
          "GET",
          adminPath(
            "alpha",
            `/channels/${otherChannel}/attachments/${attachment}/url`,
          ),
        )
      ).status,
    ).toBe(403);
  });
});

describe("deleting a Message", () => {
  it("announces message.deleted to connected members through the outbox", async () => {
    const moderator = await fixture.operator([
      { application_id: "alpha", role: "moderator" },
    ]);
    const target = (await fixture.send("alpha", "pat", channel, "remove me"))
      .id;
    const ws = await createTestClient(
      fixture.gateway.wsUrl,
      await generateTestJWT("doc", "alpha"),
    );
    await waitForMessage(ws, "connection.established");
    expect(
      await call(
        moderator,
        "DELETE",
        adminPath("alpha", `/channels/${channel}/messages/${target}`),
      ),
    ).toEqual({ status: 204, body: null });
    expect(await waitForMessage(ws, "message.deleted")).toEqual({
      type: "message.deleted",
      id: target,
      channel_id: channel,
    });
    const reader = await fixture.key("alpha", ["messages.read"]);
    const page = await ok(reader, "GET", history());
    expect(page.messages.map((m: { id: number }) => m.id)).not.toContain(
      target,
    );
    const { rows } = await fixture.pool.query(
      "SELECT action, decision, target->>'method' AS method FROM audit_events WHERE actor_id = $1",
      [moderator.id],
    );
    expect(rows).toEqual([
      { action: "messages.delete", decision: "allow", method: "DELETE" },
    ]);
  });

  it("answers 404 for a Message of another Channel, and needs messages.delete", async () => {
    const key = await fixture.key("alpha", ["messages.delete"]);
    const elsewhere = (
      await fixture.send("alpha", "pat", otherChannel, "stays")
    ).id;
    expect(
      (
        await call(
          key,
          "DELETE",
          adminPath("alpha", `/channels/${channel}/messages/${elsewhere}`),
        )
      ).status,
    ).toBe(404);
    const viewer = await fixture.operator([
      { application_id: "alpha", role: "viewer", content_read: true },
    ]);
    const reader = await fixture.key("alpha", ["messages.read"]);
    for (const caller of [viewer, reader])
      expect(
        (
          await call(
            caller,
            "DELETE",
            adminPath(
              "alpha",
              `/channels/${otherChannel}/messages/${elsewhere}`,
            ),
          )
        ).status,
      ).toBe(403);
    const { rows } = await fixture.pool.query(
      "SELECT is_deleted FROM messages WHERE id = $1",
      [elsewhere],
    );
    expect(rows).toEqual([{ is_deleted: false }]);
  });
});

describe("the audit log", () => {
  it("lists the Application's rows newest first, filtered and paged", async () => {
    const manager = await fixture.operator([
      { application_id: "alpha", role: "manager" },
    ]);
    const reader = await fixture.key("alpha", ["messages.read"]);
    await ok(reader, "GET", history());
    await ok(reader, "GET", history());
    await call(reader, "DELETE", history(`/${sent[0]}`));
    const events = adminPath("alpha", "/audit-events");
    const byKey = await ok(
      manager,
      "GET",
      `${events}?actor_type=api_key&actor_id=${reader.id}`,
    );
    expect(
      byKey.items.map((e: { action: string; decision: string }) => [
        e.action,
        e.decision,
      ]),
    ).toEqual([
      ["messages.delete", "deny"],
      ["messages.read", "allow"],
    ]);
    expect(Object.keys(byKey.items[0]).sort()).toEqual([
      "action",
      "actor_id",
      "actor_type",
      "application_id",
      "at",
      "decision",
      "id",
      "request_id",
      "target",
    ]);
    const reads = await ok(
      manager,
      "GET",
      `${events}?actor_id=${reader.id}&content_reads=true`,
    );
    expect(reads.items).toHaveLength(1);
    expect(
      (
        await ok(
          manager,
          "GET",
          `${events}?actor_id=${reader.id}&content_reads=true&action=messages.delete`,
        )
      ).items,
    ).toEqual([]);
    expect(
      (
        await ok(
          manager,
          "GET",
          `${events}?actor_id=${reader.id}&action=messages.delete`,
        )
      ).items,
    ).toHaveLength(1);
    // Every row, page by page, newest first and without repeats.
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page: {
        items: Array<{ id: number; at: string }>;
        next_cursor: string | null;
      } = await ok(
        manager,
        "GET",
        `${events}?limit=3${cursor === null ? "" : `&cursor=${cursor}`}`,
      );
      seen.push(...page.items.map((e) => e.id));
      cursor = page.next_cursor;
    } while (cursor !== null);
    const { rows } = await fixture.pool.query(
      "SELECT id FROM audit_events WHERE application_id = 'alpha' ORDER BY at DESC, id DESC",
    );
    expect(seen).toEqual(rows.map((row) => Number(row.id)));
  });

  it("needs audit.read and shows only its own Application's rows", async () => {
    const betaKey = await fixture.key("beta", ["audit.read", "messages.read"]);
    const betaChannel = await fixture.channel("beta", ["pat"]);
    await ok(
      betaKey,
      "GET",
      adminPath("beta", `/channels/${betaChannel}/messages`),
    );
    const betaRows = (
      await ok(betaKey, "GET", adminPath("beta", "/audit-events"))
    ).items;
    expect(betaRows.length).toBeGreaterThan(0);
    for (const row of betaRows) expect(row.application_id).toBe("beta");
    expect(
      (await call(betaKey, "GET", adminPath("alpha", "/audit-events"))).status,
    ).toBe(403);
    const moderator = await fixture.operator([
      { application_id: "alpha", role: "moderator", content_read: true },
    ]);
    const noGrant = await fixture.key("alpha", ["messages.read"]);
    for (const caller of [moderator, noGrant])
      expect(
        (await call(caller, "GET", adminPath("alpha", "/audit-events"))).status,
      ).toBe(403);
  });

  it("lists only allowed Content reads with content_reads=true", async () => {
    const manager = await fixture.operator([
      { application_id: "alpha", role: "manager" },
    ]);
    const refused = await fixture.key("alpha", ["channels.read"]);
    expect((await call(refused, "GET", history())).status).toBe(403);
    const events = adminPath("alpha", "/audit-events");
    expect(
      (
        await ok(
          manager,
          "GET",
          `${events}?actor_id=${refused.id}&content_reads=true`,
        )
      ).items,
    ).toEqual([]);
    expect(
      (
        await ok(
          manager,
          "GET",
          `${events}?actor_id=${refused.id}&action=messages.read`,
        )
      ).items.map((e: { decision: string }) => e.decision),
    ).toEqual(["deny"]);
  });

  it("files another Application's actor's refusal in that actor's own log", async () => {
    const betaKey = await fixture.key("beta");
    const betaOperator = await fixture.operator([
      { application_id: "beta", role: "manager", content_read: true },
    ]);
    for (const caller of [betaKey, betaOperator])
      expect((await call(caller, "GET", history())).status).toBe(403);
    const { rows } = await fixture.pool.query(
      "SELECT actor_id, application_id, decision FROM audit_events WHERE actor_id = ANY($1) ORDER BY id",
      [[betaKey.id, betaOperator.id]],
    );
    expect(rows).toEqual([
      { actor_id: betaKey.id, application_id: "beta", decision: "deny" },
      { actor_id: betaOperator.id, application_id: null, decision: "deny" },
    ]);
    const manager = await fixture.operator([
      { application_id: "alpha", role: "manager" },
    ]);
    for (const caller of [betaKey, betaOperator])
      expect(
        (
          await ok(
            manager,
            "GET",
            adminPath("alpha", `/audit-events?actor_id=${caller.id}`),
          )
        ).items,
      ).toEqual([]);
  });

  it("answers 400 for a cursor it did not write, and never pages into another Application", async () => {
    const manager = await fixture.operator([
      { application_id: "alpha", role: "manager" },
    ]);
    const events = adminPath("alpha", "/audit-events");
    const nowUs = Date.now() * 1000;
    // Decodable, but no audit row id: past 2^53, or not one at all.
    for (const id of ["9999999999999999", "9223372036854775807", "0", "01"]) {
      const cursor = encodeCursor({ createdUs: nowUs, id });
      expect(
        (await call(manager, "GET", `${events}?cursor=${cursor}`)).status,
        id,
      ).toBe(400);
    }
    // A real position of beta's log, newer than alpha's rows.
    const betaKey = await fixture.key("beta", ["messages.read"]);
    const betaChannel = await fixture.channel("beta", ["pat"]);
    await ok(
      betaKey,
      "GET",
      adminPath("beta", `/channels/${betaChannel}/messages`),
    );
    const { rows } = await fixture.pool.query(
      "SELECT id, (extract(epoch FROM at) * 1000000)::int8 AS at_us FROM audit_events WHERE actor_id = $1",
      [betaKey.id],
    );
    const cursor = encodeCursor({
      createdUs: Number(rows[0].at_us),
      id: String(rows[0].id),
    });
    const page = await ok(manager, "GET", `${events}?cursor=${cursor}`);
    expect(page.items.length).toBeGreaterThan(0);
    for (const item of page.items) {
      expect(item.application_id).toBe("alpha");
      expect(item.actor_id).not.toBe(betaKey.id);
    }
  });
});
