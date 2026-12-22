// Every method of the SDK against the real gateway and a real Postgres.
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createKithwireServer,
  isKithwireError,
  KithwireAbortError,
  KithwireBadRequestError,
  KithwireChannelFullError,
  KithwireConflictError,
  KithwireForbiddenError,
  KithwireNetworkError,
  KithwireNotFoundError,
  KithwireRateLimitedError,
  type KithwireServer,
  KithwireTimeoutError,
  KithwireUnauthorizedError,
} from "../../src";
import {
  verifyWebhookSignature,
  WEBHOOK_EVENT_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from "../../src/webhooks";
import {
  type PrivateGateway,
  startPrivateGateway,
} from "../helpers/private-gateway";

const APP = "sdk";
const CHANNEL_MAX_MEMBERS = 4;
const USERS = ["alice", "bob", "carol", "dave", "erin"];

let fixture: PrivateGateway;
let baseUrl: string;
let keyId: string;
let kithwire: KithwireServer;
const standIns: Server[] = [];

const clientFor = (apiKey: string, applicationId = APP) =>
  createKithwireServer({ baseUrl, apiKey, applicationId });

const collect = async <Item>(items: AsyncIterable<Item>): Promise<Item[]> => {
  const all: Item[] = [];
  for await (const item of items) all.push(item);
  return all;
};

// One field of a client API answer, read without trusting its shape.
const fieldAt = (body: unknown, name: string): unknown => {
  if (typeof body !== "object" || body === null)
    throw new Error(`Expected an object carrying ${name}`);
  return Object.entries(body).find(([key]) => key === name)?.[1];
};

const numberAt = (body: unknown, name: string): number => {
  const value = fieldAt(body, name);
  if (typeof value !== "number") throw new Error(`${name} is not a number`);
  return value;
};

const stringAt = (body: unknown, name: string): string => {
  const value = fieldAt(body, name);
  if (typeof value !== "string") throw new Error(`${name} is not a string`);
  return value;
};

// A request on the client API, as the client SDK makes it with a session token.
const asUser = (token: string, method: string, path: string, body?: unknown) =>
  fetch(baseUrl + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const sendText = async (token: string, channelId: string, content: string) => {
  const response = await asUser(
    token,
    "POST",
    `/channels/${channelId}/messages`,
    {
      type: "text",
      content,
      client_msg_id: randomUUID(),
    },
  );
  expect(response.status, await response.clone().text()).toBe(201);
  return numberAt(await response.json(), "id");
};

// A local HTTP server standing in for a proxy; resolves its origin.
const standIn = (handle: Parameters<typeof createServer>[1]) =>
  new Promise<string>((resolve) => {
    const server = createServer(handle);
    standIns.push(server);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${port}`);
    });
  });

beforeAll(async () => {
  fixture = await startPrivateGateway({
    channelMaxMembers: CHANNEL_MAX_MEMBERS,
  });
  baseUrl = fixture.gateway.httpUrl;
  const key = await fixture.application(APP, "Server SDK");
  keyId = key.keyId;
  kithwire = clientFor(key.secret);
}, 60_000);

afterAll(async () => {
  for (const server of standIns) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await fixture?.stop();
}, 60_000);

describe("application and policy", () => {
  it("reads and updates the Application's settings", async () => {
    expect(await kithwire.application.get()).toMatchObject({
      id: APP,
      name: "Server SDK",
    });

    const updated = await kithwire.application.update({
      name: "Server SDK suite",
      sessionTtlSeconds: 1800,
    });

    expect(updated).toMatchObject({
      name: "Server SDK suite",
      sessionTtlSeconds: 1800,
    });
    expect(await kithwire.application.get()).toEqual(updated);
  });

  it("replaces and reads the policy", async () => {
    const policy = {
      preset: "collaborative" as const,
      deny: { member: ["member.remove" as const] },
    };

    expect(await kithwire.policy.replace(policy)).toEqual(policy);
    expect(await kithwire.policy.get()).toEqual(policy);
  });
});

describe("users", () => {
  it("creates Users, updates a profile and reads it back", async () => {
    for (const id of USERS) await kithwire.users.upsert(id, { nickname: id });

    const updated = await kithwire.users.upsert("alice", {
      nickname: "Alice",
      profileUrl: "https://example.com/alice.png",
      metadata: { plan: "pro" },
    });

    expect(updated).toMatchObject({
      applicationId: APP,
      id: "alice",
      nickname: "Alice",
      profileUrl: "https://example.com/alice.png",
      metadata: { plan: "pro" },
      status: "active",
    });
    expect(await kithwire.users.get("alice")).toEqual(updated);
  });

  it("sets a User's rate limit multiplier, keeps it on profile updates and refuses one out of range", async () => {
    expect(await kithwire.users.get("bob")).toMatchObject({
      rateLimitMultiplier: 1,
    });
    await kithwire.users.upsert("bob", { rateLimitMultiplier: 5 });
    expect(
      await kithwire.users.upsert("bob", { nickname: "Bob" }),
    ).toMatchObject({
      nickname: "Bob",
      rateLimitMultiplier: 5,
    });
    await expect(
      kithwire.users.upsert("bob", { rateLimitMultiplier: 101 }),
    ).rejects.toBeInstanceOf(KithwireBadRequestError);
    await kithwire.users.upsert("bob", { rateLimitMultiplier: 1 });
  });

  it("lists Users page by page, and walks every page", async () => {
    const first = await kithwire.users.list({ limit: 2 });
    const second = await kithwire.users.list({
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });

    expect(first.items.map((user) => user.id)).toEqual(["alice", "bob"]);
    expect(second.items.map((user) => user.id)).toEqual(["carol", "dave"]);
    expect(second.nextCursor).toEqual(expect.any(String));
    expect(
      (await collect(kithwire.users.listAll({ limit: 2 }))).map(
        (user) => user.id,
      ),
    ).toEqual(USERS);
  });

  it("searches by prefix and filters by status", async () => {
    await kithwire.users.setStatus("erin", "disabled");

    expect(
      (await kithwire.users.list({ query: "car" })).items.map(
        (user) => user.id,
      ),
    ).toEqual(["carol"]);
    expect(
      (await collect(kithwire.users.listAll({ status: "disabled" }))).map(
        (user) => user.id,
      ),
    ).toEqual(["erin"]);
  });

  it("disables a User, whose sessions are then refused, and enables them again", async () => {
    const disabled = await kithwire.users.setStatus("dave", "disabled");

    expect(disabled.status).toBe("disabled");
    await expect(kithwire.users.sessions.issue("dave")).rejects.toBeInstanceOf(
      KithwireForbiddenError,
    );
    expect((await kithwire.users.setStatus("dave", "active")).status).toBe(
      "active",
    );
  });
});

describe("sessions", () => {
  it("issues a session the client API accepts", async () => {
    const session = await kithwire.users.sessions.issue("alice");

    const response = await asUser(session.token, "GET", "/session");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ user_id: "alice" });
    expect(Date.parse(session.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("issues a session that ends when asked, however the time is given", async () => {
    const expiresAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 600_000);

    for (const given of [expiresAt, expiresAt.toISOString(), +expiresAt]) {
      const session = await kithwire.users.sessions.issue("alice", {
        expiresAt: given,
      });

      expect(session.expiresAt).toBe(expiresAt.toISOString());
    }
  });

  it("issues a session that lasts the seconds asked for", async () => {
    const before = Date.now();

    const session = await kithwire.users.sessions.issue("alice", {
      ttlSeconds: 600,
    });

    // The gateway keeps whole seconds.
    const ends = Date.parse(session.expiresAt);
    expect(ends).toBeGreaterThan(before + 599_000);
    expect(ends).toBeLessThanOrEqual(Date.now() + 600_000);
  });

  it("refuses a lifetime beyond the Application's limit", async () => {
    const { sessionMaxTtlSeconds } = await kithwire.application.get();

    await expect(
      kithwire.users.sessions.issue("alice", {
        ttlSeconds: sessionMaxTtlSeconds + 3600,
      }),
    ).rejects.toBeInstanceOf(KithwireBadRequestError);
  });

  it("lists a User's sessions and revokes one", async () => {
    const kept = await kithwire.users.sessions.issue("bob");
    const revoked = await kithwire.users.sessions.issue("bob");

    await kithwire.sessions.revoke(revoked.sessionId);
    // Revoking again changes nothing, which is why a revocation may be retried.
    await expect(
      kithwire.sessions.revoke(revoked.sessionId),
    ).resolves.toBeUndefined();

    expect((await asUser(revoked.token, "GET", "/session")).status).toBe(401);
    expect((await asUser(kept.token, "GET", "/session")).status).toBe(200);
    const first = await kithwire.users.sessions.list("bob", { limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    const sessions = await collect(
      kithwire.users.sessions.listAll("bob", { limit: 1 }),
    );
    expect(sessions).toHaveLength(2);
    expect(
      sessions.find((session) => session.id === kept.sessionId),
    ).toMatchObject({
      userId: "bob",
      issuedBy: `api_key:${keyId}`,
      revokedAt: null,
    });
    expect(
      sessions.find((session) => session.id === revoked.sessionId)?.revokedAt,
    ).toEqual(expect.any(String));
  });

  it("revokes every session of a User", async () => {
    const sessions = [
      await kithwire.users.sessions.issue("carol"),
      await kithwire.users.sessions.issue("carol"),
    ];

    await kithwire.users.sessions.revokeAll("carol");
    await expect(
      kithwire.users.sessions.revokeAll("carol"),
    ).resolves.toBeUndefined();

    for (const { token } of sessions)
      expect((await asUser(token, "GET", "/session")).status).toBe(401);
  });
});

describe("channels, participants and admins", () => {
  let channelId: string;

  it("creates a Channel with its Participants and reads it", async () => {
    const created = await kithwire.channels.create({
      type: "support",
      metadata: { topic: "billing" },
      participants: [
        { userId: "alice", role: "customer" },
        { userId: "bob", role: "agent", metadata: { agent: true } },
      ],
    });
    channelId = created.id;

    expect(created).toMatchObject({
      type: "support",
      status: "active",
      metadata: { topic: "billing" },
      lastMessageAt: null,
    });
    expect(
      created.participants.map(({ userId, role }) => ({ userId, role })),
    ).toEqual(
      expect.arrayContaining([
        { userId: "alice", role: "customer" },
        { userId: "bob", role: "agent" },
      ]),
    );
    expect(await kithwire.channels.get(channelId)).toMatchObject({
      id: channelId,
      type: "support",
      lastMessageAt: null,
    });
  });

  it("updates a Channel", async () => {
    const updated = await kithwire.channels.update(channelId, {
      metadata: { topic: "refund" },
    });

    expect(updated).toMatchObject({
      id: channelId,
      metadata: { topic: "refund" },
      status: "active",
      lastMessageAt: null,
    });
    expect(updated.participants).toHaveLength(2);
  });

  it("lists Channels with filters, across more than one page", async () => {
    const ended = await kithwire.channels.create({
      type: "support",
      participants: [{ userId: "alice", role: "customer" }],
    });
    await kithwire.channels.update(ended.id, { status: "ended" });
    const other = await kithwire.channels.create({
      type: "team",
      participants: [{ userId: "bob", role: "member" }],
    });

    const first = await kithwire.channels.list({ sort: "created", limit: 2 });
    const second = await kithwire.channels.list({
      sort: "created",
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });

    // Newest first.
    expect(first.items.map((channel) => channel.id)).toEqual([
      other.id,
      ended.id,
    ]);
    expect(second.items.map((channel) => channel.id)).toEqual([channelId]);
    expect(second.nextCursor).toBeNull();
    expect(
      (
        await collect(kithwire.channels.listAll({ type: "support", limit: 1 }))
      ).map((channel) => channel.id),
    ).toEqual(expect.arrayContaining([channelId, ended.id]));
    expect(
      (await kithwire.channels.list({ status: "ended" })).items.map(
        (channel) => channel.id,
      ),
    ).toEqual([ended.id]);
  });

  it("adds, lists and removes Participants", async () => {
    await kithwire.channels.participants.add(channelId, {
      userId: "carol",
      role: "member",
    });

    const first = await kithwire.channels.participants.list(channelId, {
      limit: 2,
    });
    expect(first.items.map((participant) => participant.userId)).toEqual([
      "alice",
      "bob",
    ]);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(
      (
        await collect(
          kithwire.channels.participants.listAll(channelId, { limit: 2 }),
        )
      ).map(({ userId, role, isAdmin }) => ({ userId, role, isAdmin })),
    ).toEqual([
      { userId: "alice", role: "customer", isAdmin: false },
      { userId: "bob", role: "agent", isAdmin: false },
      { userId: "carol", role: "member", isAdmin: false },
    ]);

    await kithwire.channels.participants.remove(channelId, "carol");
    // Removing again changes nothing, which is why a removal may be retried.
    await expect(
      kithwire.channels.participants.remove(channelId, "carol"),
    ).resolves.toBeUndefined();

    expect(
      (await collect(kithwire.channels.participants.listAll(channelId))).map(
        (participant) => participant.userId,
      ),
    ).toEqual(["alice", "bob"]);
  });

  it("assigns and removes a Channel admin", async () => {
    const isAdmin = async (userId: string) =>
      (await collect(kithwire.channels.participants.listAll(channelId))).find(
        (participant) => participant.userId === userId,
      )?.isAdmin;

    await kithwire.channels.admins.assign(channelId, "alice");
    expect(await isAdmin("alice")).toBe(true);

    await kithwire.channels.admins.assign(channelId, "alice");
    await kithwire.channels.admins.remove(channelId, "alice");
    expect(await isAdmin("alice")).toBe(false);
    // Assigned or removed twice, the answer is the same: both may be retried.
    await expect(
      kithwire.channels.admins.remove(channelId, "alice"),
    ).resolves.toBeUndefined();
  });

  it("refuses a Participant beyond the member limit with KithwireChannelFullError", async () => {
    await kithwire.channels.participants.add(channelId, {
      userId: "carol",
      role: "member",
    });
    await kithwire.channels.participants.add(channelId, {
      userId: "dave",
      role: "member",
    });
    await kithwire.users.upsert("frank");

    const refused = kithwire.channels.participants.add(channelId, {
      userId: "frank",
      role: "member",
    });

    await expect(refused).rejects.toBeInstanceOf(KithwireChannelFullError);
    await expect(refused).rejects.toMatchObject({
      status: 400,
      code: "channel_full",
      maxMembers: CHANNEL_MAX_MEMBERS,
    });
  });
});

describe("messages and the audit log", () => {
  const REQUEST_ID = `sdk-suite-${randomUUID()}`;
  let channelId: string;
  let token: string;
  let sent: number[];

  beforeAll(async () => {
    const channel = await kithwire.channels.create({
      type: "history",
      participants: [{ userId: "alice", role: "member" }],
    });
    channelId = channel.id;
    token = (await kithwire.users.sessions.issue("alice")).token;
    sent = [];
    for (const content of ["one", "two", "three", "four", "five"])
      sent.push(await sendText(token, channelId, content));
  });

  it("reads history back from the newest Message, a page at a time", async () => {
    const newest = await kithwire.channels.messages.list(channelId, {
      limit: 2,
    });
    const older = await kithwire.channels.messages.list(channelId, {
      before: newest.items.at(-1)?.id,
      limit: 2,
    });

    expect(newest.items.map((message) => message.content)).toEqual([
      "five",
      "four",
    ]);
    expect(newest.hasMore).toBe(true);
    expect(older.items.map((message) => message.id)).toEqual([
      sent[2],
      sent[1],
    ]);
    expect(newest.items[0]).toMatchObject({
      channelId,
      senderId: "alice",
      type: "text",
      isDeleted: false,
      attachments: [],
    });
  });

  it("reads history forward after a Message, oldest first", async () => {
    const newer = await kithwire.channels.messages.list(channelId, {
      after: sent[1],
      limit: 2,
    });
    const rest = await kithwire.channels.messages.list(channelId, {
      after: newer.items.at(-1)?.id,
    });

    expect(newer.items.map((message) => message.id)).toEqual(sent.slice(2, 4));
    expect(newer.hasMore).toBe(true);
    expect(rest).toMatchObject({ items: [{ id: sent[4] }], hasMore: false });
  });

  it("walks all of history in either direction, in the order a page has", async () => {
    const back = await collect(
      kithwire.channels.messages.listAll(channelId, { limit: 2 }),
    );
    const backFrom = await collect(
      kithwire.channels.messages.listAll(channelId, {
        before: sent[3],
        limit: 2,
      }),
    );
    const forward = await collect(
      kithwire.channels.messages.listAll(channelId, {
        after: sent[0],
        limit: 2,
      }),
    );

    expect(back.map((message) => message.id)).toEqual([...sent].reverse());
    expect(backFrom.map((message) => message.id)).toEqual(
      sent.slice(0, 3).reverse(),
    );
    expect(forward.map((message) => message.id)).toEqual(sent.slice(1));
  });

  it("deletes a Message, which leaves history", async () => {
    const [first] = sent;
    if (first === undefined) throw new Error("No Message was sent");

    await kithwire.channels.messages.delete(channelId, first);

    expect(
      (await kithwire.channels.messages.list(channelId)).items.map(
        (message) => message.id,
      ),
    ).toEqual(sent.slice(1).reverse());
    // Deleting again changes nothing, which is why a deletion may be retried.
    await expect(
      kithwire.channels.messages.delete(channelId, first),
    ).resolves.toBeUndefined();
    await expect(
      kithwire.channels.messages.delete(channelId, 999_999_999),
    ).rejects.toBeInstanceOf(KithwireNotFoundError);
  });

  it("issues a download URL for an attachment", async () => {
    const body = "%PDF-1.4 server sdk";
    const presigned = await asUser(
      token,
      "POST",
      `/channels/${channelId}/uploads`,
      {
        file_name: "note.pdf",
        mime_type: "application/pdf",
        file_size: body.length,
      },
    );
    expect(presigned.status, await presigned.clone().text()).toBe(201);
    const upload: unknown = await presigned.json();
    const storage_key = stringAt(upload, "storage_key");
    const put = await fetch(stringAt(upload, "upload_url"), {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      body,
    });
    expect(put.ok).toBe(true);
    const posted = await asUser(
      token,
      "POST",
      `/channels/${channelId}/messages`,
      {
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
      },
    );
    expect(posted.status, await posted.clone().text()).toBe(201);

    const { items } = await kithwire.channels.messages.list(channelId, {
      limit: 1,
    });
    const attachment = items[0]?.attachments[0];
    if (attachment === undefined)
      throw new Error("The Message has no attachment");
    const download = await kithwire.channels.messages.attachmentUrl(
      channelId,
      attachment.id,
    );

    expect(attachment).toMatchObject({
      fileName: "note.pdf",
      mimeType: "application/pdf",
      fileSize: body.length,
    });
    expect(Date.parse(download.expiresAt)).toBeGreaterThan(Date.now());
    expect(await (await fetch(download.url)).text()).toBe(body);
  });

  it("reads the audit log, where a Content read carries the request id the caller gave", async () => {
    const auditor = await kithwire.apiKeys.create({
      name: "auditor",
      grants: ["messages.read"],
    });
    await clientFor(auditor.secret).channels.messages.list(
      channelId,
      {},
      { requestId: REQUEST_ID },
    );

    const reads = await kithwire.auditEvents.list({ contentReads: true });
    const read = reads.items.find((event) => event.requestId === REQUEST_ID);

    expect(read).toMatchObject({
      applicationId: APP,
      actorType: "api_key",
      action: "messages.read",
      decision: "allow",
      target: { channel_id: channelId },
    });
    expect(reads.items.every((event) => event.action === "messages.read")).toBe(
      true,
    );
  });

  it("walks the audit log across pages, newest first, with filters", async () => {
    const first = await kithwire.auditEvents.list({ limit: 2 });
    const all = await collect(kithwire.auditEvents.listAll({ limit: 5 }));
    const byKey = await collect(
      kithwire.auditEvents.listAll({
        actorType: "api_key",
        actorId: keyId,
        action: "channels.write",
        limit: 1,
      }),
    );

    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(all.length).toBeGreaterThan(5);
    expect(all.slice(0, 2)).toEqual(first.items);
    expect(all.map((event) => event.id)).toEqual(
      all.map((event) => event.id).sort((a, b) => b - a),
    );
    expect(byKey.length).toBeGreaterThan(1);
    expect(
      byKey.every(
        (event) => event.action === "channels.write" && event.actorId === keyId,
      ),
    ).toBe(true);
  });
});

describe("API keys", () => {
  it("creates a key whose secret works, and lists it", async () => {
    const expiresAt = new Date(Date.now() + 86_400_000);

    const created = await kithwire.apiKeys.create({
      name: "reader",
      grants: ["users.read"],
      expiresAt,
    });

    expect(created).toMatchObject({
      name: "reader",
      grants: ["users.read"],
      createdBy: `api_key:${keyId}`,
      expiresAt: expiresAt.toISOString(),
      revokedAt: null,
    });
    expect(created.secret.startsWith(created.prefix)).toBe(true);
    expect((await clientFor(created.secret).users.get("alice")).id).toBe(
      "alice",
    );
    const first = await kithwire.apiKeys.list({ limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(
      (await collect(kithwire.apiKeys.listAll({ limit: 1 }))).map(
        (key) => key.name,
      ),
    ).toEqual(expect.arrayContaining(["full-access", "auditor", "reader"]));
  });

  it("refuses a second key of the same name with KithwireConflictError", async () => {
    const refused = kithwire.apiKeys.create({ name: "reader", grants: [] });

    await expect(refused).rejects.toBeInstanceOf(KithwireConflictError);
    await expect(refused).rejects.toMatchObject({
      status: 409,
      code: "conflict",
    });
  });

  it("updates, rolls and revokes a key", async () => {
    const created = await kithwire.apiKeys.create({
      name: "rotating",
      grants: ["users.read"],
    });

    const updated = await kithwire.apiKeys.update(created.id, {
      name: "rotated",
      grants: ["users.read", "channels.read"],
    });
    const rolled = await kithwire.apiKeys.roll(created.id);

    expect(updated).toMatchObject({
      id: created.id,
      name: "rotated",
      grants: ["users.read", "channels.read"],
    });
    expect(rolled.id).toBe(created.id);
    expect(rolled.secret).not.toBe(created.secret);
    await expect(
      clientFor(created.secret).users.get("alice"),
    ).rejects.toBeInstanceOf(KithwireUnauthorizedError);
    expect((await clientFor(rolled.secret).channels.list()).items).not.toEqual(
      [],
    );

    await kithwire.apiKeys.revoke(created.id);

    await expect(
      clientFor(rolled.secret).users.get("alice"),
    ).rejects.toBeInstanceOf(KithwireUnauthorizedError);
    // A revoked key answers a second revocation as an unknown key does, which
    // is why the SDK sends a revocation once.
    await expect(kithwire.apiKeys.revoke(created.id)).rejects.toBeInstanceOf(
      KithwireNotFoundError,
    );
    await expect(kithwire.apiKeys.revoke(randomUUID())).rejects.toBeInstanceOf(
      KithwireNotFoundError,
    );
  });
});

describe("webhooks", () => {
  interface Received {
    headers: Record<string, string | string[] | undefined>;
    body: string;
    // Answers the request 204; until then the gateway waits for it.
    answer: () => void;
  }

  // A receiver on loopback, which the test gateway may send to.
  const receiver = async () => {
    const received: Received[] = [];
    const waiting: ((delivery: Received) => void)[] = [];
    const origin = await standIn((request, response) => {
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        const delivery = {
          headers: request.headers,
          body,
          answer: () => response.writeHead(204).end(),
        };
        const waiter = waiting.shift();
        if (waiter === undefined) received.push(delivery);
        else waiter(delivery);
      });
    });
    const next = () =>
      new Promise<Received>((resolve) => {
        const ready = received.shift();
        if (ready === undefined) waiting.push(resolve);
        else resolve(ready);
      });
    return { url: `${origin}/kithwire`, next };
  };

  it("manages an endpoint and delivers a signed event that @kithwire/server/webhooks verifies", async () => {
    const { url, next } = await receiver();
    const created = await kithwire.webhooks.create({
      url,
      events: ["message.new"],
      description: "SDK suite",
    });
    expect(created).toMatchObject({
      url,
      events: ["message.new"],
      description: "SDK suite",
      enabled: true,
      includeContent: false,
      createdBy: `api_key:${keyId}`,
    });
    expect(created.secret).toEqual(expect.any(String));
    expect(await kithwire.webhooks.get(created.id)).toEqual(
      expect.not.objectContaining({ secret: expect.anything() }),
    );
    expect((await kithwire.webhooks.list()).map(({ id }) => id)).toContain(
      created.id,
    );

    for (const id of ["alice", "bob"])
      await kithwire.users.upsert(id, { nickname: id });
    const channel = await kithwire.channels.create({
      type: "webhooks",
      participants: [
        { userId: "alice", role: "member" },
        { userId: "bob", role: "member" },
      ],
    });
    const token = (await kithwire.users.sessions.issue("alice")).token;
    await sendText(token, channel.id, "hello");

    const delivery = await next();
    const header = delivery.headers[WEBHOOK_SIGNATURE_HEADER];
    expect(typeof header).toBe("string");
    await expect(
      verifyWebhookSignature({
        secret: created.secret,
        header: String(header),
        body: delivery.body,
      }),
    ).resolves.toBe(true);
    expect(JSON.parse(delivery.body)).toMatchObject({
      id: delivery.headers[WEBHOOK_EVENT_ID_HEADER],
      type: "message.new",
      application_id: APP,
    });

    // Pending until the receiver answers, and settled a moment after.
    const [inFlight] = await collect(
      kithwire.webhooks.deliveries.listAll(created.id),
    );
    expect(inFlight).toMatchObject({ status: "pending", attempts: 1 });
    delivery.answer();
    const listed = await vi.waitFor(
      async () => {
        const [settled] = await collect(
          kithwire.webhooks.deliveries.listAll(created.id),
        );
        expect(settled?.status).toBe("delivered");
        return settled;
      },
      { timeout: 10_000, interval: 50 },
    );
    expect(listed).toMatchObject({
      eventType: "message.new",
      channelId: channel.id,
      status: "delivered",
      attempts: 1,
      responseStatus: 204,
    });

    // A rolled secret signs what is sent from then on; the old one no longer
    // verifies.
    const rolled = await kithwire.webhooks.rollSecret(created.id);
    expect(rolled.secret).not.toBe(created.secret);
    const redelivered = await kithwire.webhooks.deliveries.redeliver(
      created.id,
      listed?.id ?? 0,
    );
    expect(redelivered).toMatchObject({ status: "pending", attempts: 0 });
    const again = await next();
    again.answer();
    const check = (secret: string) =>
      verifyWebhookSignature({
        secret,
        header: String(again.headers[WEBHOOK_SIGNATURE_HEADER]),
        body: again.body,
      });
    await expect(check(rolled.secret)).resolves.toBe(true);
    await expect(check(created.secret)).resolves.toBe(false);

    expect(
      await kithwire.webhooks.update(created.id, { enabled: false }),
    ).toMatchObject({ enabled: false });
    await kithwire.webhooks.remove(created.id);
    await expect(kithwire.webhooks.get(created.id)).rejects.toBeInstanceOf(
      KithwireNotFoundError,
    );
    await expect(kithwire.webhooks.remove(created.id)).rejects.toBeInstanceOf(
      KithwireNotFoundError,
    );
  });

  it("refuses a destination the gateway may not send to", async () => {
    await expect(
      kithwire.webhooks.create({
        url: "http://169.254.169.254/latest",
        events: ["message.new"],
      }),
    ).rejects.toBeInstanceOf(KithwireBadRequestError);
  });
});

describe("failures, from real responses", () => {
  it("400: KithwireBadRequestError for a request the Admin API does not accept", async () => {
    const refused = kithwire.users.list({ limit: 1000 });

    await expect(refused).rejects.toBeInstanceOf(KithwireBadRequestError);
    await expect(refused).rejects.toMatchObject({
      status: 400,
      code: "bad_request",
      method: "GET",
      path: `/admin/v1/applications/${APP}/users`,
    });
  });

  it("401: KithwireUnauthorizedError for an unknown key", async () => {
    const refused = clientFor(`kithwire_sk_${"x".repeat(43)}`).users.get(
      "alice",
    );

    await expect(refused).rejects.toBeInstanceOf(KithwireUnauthorizedError);
    await expect(refused).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
    });
  });

  it("403: KithwireForbiddenError for a key without the grant, audited under the error's request id", async () => {
    const limited = clientFor(
      (
        await kithwire.apiKeys.create({
          name: "limited",
          grants: ["users.read"],
        })
      ).secret,
    );

    const error: unknown = await limited.users
      .upsert("mallory")
      .catch((cause: unknown) => cause);

    if (!(error instanceof KithwireForbiddenError)) throw error;
    expect(error).toMatchObject({ status: 403, code: "forbidden" });
    const denied = await collect(
      kithwire.auditEvents.listAll({ action: "users.write" }),
    );
    expect(
      denied.find((event) => event.requestId === error.requestId),
    ).toMatchObject({ decision: "deny", actorType: "api_key" });
  });

  it("404: KithwireNotFoundError for what does not exist", async () => {
    const error: unknown = await kithwire.users
      .get("nobody")
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(KithwireNotFoundError);
    expect(isKithwireError(error, "not_found")).toBe(true);
    await expect(kithwire.channels.get(randomUUID())).rejects.toMatchObject({
      status: 404,
      code: "not_found",
      message: "Channel not found",
    });
  });

  it("KithwireNetworkError when nothing listens at the base URL", async () => {
    const origin = await standIn(() => undefined);
    const server = standIns.pop();
    await new Promise((resolve) => server?.close(resolve));
    const unreachable = createKithwireServer({
      baseUrl: origin,
      apiKey: "unused",
      applicationId: APP,
      retry: { maxRetries: 1, baseDelayMs: 1 },
    });

    await expect(unreachable.application.get()).rejects.toBeInstanceOf(
      KithwireNetworkError,
    );
  });

  it("KithwireTimeoutError when no response arrives in time", async () => {
    const silent = createKithwireServer({
      baseUrl: await standIn(() => undefined),
      apiKey: "unused",
      applicationId: APP,
      timeoutMs: 100,
    });

    const refused = silent.application.get();

    await expect(refused).rejects.toBeInstanceOf(KithwireTimeoutError);
    await expect(refused).rejects.toMatchObject({
      code: "timeout",
      timeoutMs: 100,
    });
  });

  it("KithwireAbortError when the caller's signal aborts a request in flight", async () => {
    const silent = createKithwireServer({
      baseUrl: await standIn(() => undefined),
      apiKey: "unused",
      applicationId: APP,
    });
    const controller = new AbortController();
    const reason = new Error("The caller gave up");

    const refused = silent.application.get({ signal: controller.signal });
    controller.abort(reason);

    await expect(refused).rejects.toBeInstanceOf(KithwireAbortError);
    await expect(refused).rejects.toMatchObject({ code: "aborted", reason });
  });

  it("KithwireAbortError, not KithwireTimeoutError, when a deadline signal ends the call", async () => {
    const silent = createKithwireServer({
      baseUrl: await standIn(() => undefined),
      apiKey: "unused",
      applicationId: APP,
    });

    const error: unknown = await silent.application
      .get({ signal: AbortSignal.timeout(50) })
      .catch((cause: unknown) => cause);

    if (!(error instanceof KithwireAbortError)) throw error;
    expect(error.reason).toMatchObject({ name: "TimeoutError" });
  });

  // The Admin API itself never answers 429: a proxy in front of it may.
  it("429: KithwireRateLimitedError with Retry-After, and a retried read that then succeeds", async () => {
    let requests = 0;
    const origin = await standIn((request, response) => {
      requests += 1;
      if (requests <= 2) {
        response.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": requests === 1 ? "120" : "0",
        });
        response.end(JSON.stringify({ error: "Too many requests" }));
        return;
      }
      // Hand the third attempt to the real gateway.
      void fetch(baseUrl + request.url, {
        headers: { Authorization: request.headers.authorization ?? "" },
      }).then(async (answer) => {
        response.writeHead(answer.status, {
          "Content-Type": "application/json",
        });
        response.end(await answer.text());
      });
    });
    const key = await kithwire.apiKeys.create({
      name: "throttled",
      grants: ["application.read"],
    });
    const throttled = createKithwireServer({
      baseUrl: origin,
      apiKey: key.secret,
      applicationId: APP,
      retry: { baseDelayMs: 1 },
    });

    // Asked to wait two minutes: the caller is told, not kept waiting.
    const refused = throttled.application.get();
    await expect(refused).rejects.toBeInstanceOf(KithwireRateLimitedError);
    await expect(refused).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      message: "Too many requests",
      retryAfter: 120,
    });
    expect(requests).toBe(1);

    // Asked to retry at once: the read is repeated and answered.
    expect((await throttled.application.get()).id).toBe(APP);
    expect(requests).toBe(3);
  });
});
