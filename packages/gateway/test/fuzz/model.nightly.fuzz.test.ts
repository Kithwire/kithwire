import { randomUUID } from "node:crypto";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import type pg from "pg";
import type WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "../helpers/database";
import { fixtureBody } from "../helpers/fixture-body";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import {
  createTestClient,
  sendFrame,
  takeAll,
  waitForFrame,
} from "../helpers/ws-client";
import { FUZZ_GATEWAY_LIMITS } from "./frame-fuzzer";

const USERS = ["u1", "u2", "u3"] as const;
const CHANNELS = ["c1", "c2"] as const;
type User = (typeof USERS)[number];
type ChannelName = (typeof CHANNELS)[number];
// The other application's user, with the same user id as u1.
const SENTINEL_APP = "alpha";
const FRAME_DEADLINE_MS = 5000;

let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  await pool.query(
    `INSERT INTO applications (id,name,policy) VALUES ($1,'Alpha','{"preset":"collaborative"}')
     ON CONFLICT (id) DO UPDATE SET policy = EXCLUDED.policy`,
    [SENTINEL_APP],
  );
  gateway = await startTestGateway(FUZZ_GATEWAY_LIMITS);
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

// --- The pure model ---

interface ModelMessage {
  readonly id: number;
  readonly channel: ChannelName;
  readonly sender: User;
  readonly custom: boolean;
  content: string;
  deleted: boolean;
  actions: number;
}

interface Model {
  members: Record<ChannelName, Set<User>>;
  readonly admins: Record<ChannelName, User>;
  messages: ModelMessage[];
  online: Set<User>;
}

const liveMessages = (model: Model, channel: ChannelName) =>
  model.messages.filter((m) => m.channel === channel && !m.deleted);

// --- The real system, as clients see it ---

type View = Map<ChannelName, Map<number, string>>;

interface Real {
  readonly prefix: string;
  readonly channelIds: Record<ChannelName, string>;
  readonly channelOf: Map<string, ChannelName>;
  readonly tokens: Map<User, string>;
  readonly sockets: Map<User, WebSocket>;
  readonly views: Map<User, View>;
  // Deliveries to a socket of a user the model says is not in the channel.
  readonly violations: string[];
  // Membership as the model had it when a frame arrived.
  readonly memberNow: (user: User, channel: ChannelName) => boolean;
}

const userId = (real: Real, user: User) => `${real.prefix}-${user}`;

function track(real: Real, user: User, ws: WebSocket) {
  const view: View = new Map();
  real.views.set(user, view);
  ws.on("message", (data) => {
    const frame = JSON.parse(data.toString()) as Record<string, unknown>;
    const channel = real.channelOf.get(String(frame["channel_id"]));
    if (!channel) return;
    const messages = view.get(channel) ?? new Map<number, string>();
    view.set(channel, messages);
    const id = Number(frame["id"]);
    switch (frame["type"]) {
      case "message.new":
        if (!real.memberNow(user, channel))
          real.violations.push(`${user} got message.new ${id} in ${channel}`);
        messages.set(id, String(frame["content"]));
        return;
      case "message.updated":
        if (messages.has(id)) messages.set(id, String(frame["content"]));
        return;
      case "message.deleted":
        messages.delete(id);
        return;
      case "sync.response":
        messages.clear();
        for (const m of frame["messages"] as Array<Record<string, unknown>>)
          messages.set(Number(m["id"]), String(m["content"]));
        return;
    }
  });
}

const socketOf = (real: Real, user: User) => {
  const ws = real.sockets.get(user);
  if (!ws) throw new Error(`${user} has no socket`);
  return ws;
};

const expectFrame = (
  real: Real,
  user: User,
  what: string,
  matches: (frame: Record<string, unknown>) => boolean,
) =>
  waitForFrame(
    socketOf(real, user),
    matches,
    `${what} at ${user}`,
    FRAME_DEADLINE_MS,
  );

async function syncChannels(real: Real, user: User, channels: ChannelName[]) {
  if (channels.length === 0) return;
  sendFrame(socketOf(real, user), {
    type: "sync.request",
    channels: channels.map((c) => ({
      channel_id: real.channelIds[c],
      last_msg_id: 0,
    })),
  });
  for (const channel of channels)
    await expectFrame(
      real,
      user,
      "sync.response",
      (f) =>
        f["type"] === "sync.response" &&
        f["channel_id"] === real.channelIds[channel],
    );
}

async function connect(model: Model, real: Real, user: User) {
  const ws = await createTestClient(gateway.wsUrl, real.tokens.get(user)!);
  real.sockets.set(user, ws);
  track(real, user, ws);
  await waitForFrame(ws, (f) => f["type"] === "connection.established");
  await syncChannels(
    real,
    user,
    CHANNELS.filter((c) => model.members[c].has(user)),
  );
}

const refusal = async (real: Real, user: User, ref: string, code: number) => {
  const error = await expectFrame(
    real,
    user,
    "error",
    (f) => f["type"] === "error" && f["ref"] === ref,
  );
  expect(error["code"]).toBe(code);
};

// --- Commands ---

type Command = fc.AsyncCommand<Model, Real>;

class Send implements Command {
  constructor(
    readonly user: User,
    readonly channel: ChannelName,
    readonly custom: boolean,
  ) {}
  check = (m: Model) => m.online.has(this.user);
  async run(m: Model, r: Real) {
    const ref = randomUUID();
    const content = `${this.user} ${randomUUID().slice(0, 8)}`;
    sendFrame(socketOf(r, this.user), {
      type: "message.send",
      ref,
      channel_id: r.channelIds[this.channel],
      client_msg_id: randomUUID(),
      content,
      ...(this.custom ? { msg_type: "custom", custom_type: "poll" } : {}),
    });
    if (!m.members[this.channel].has(this.user))
      return refusal(r, this.user, ref, 4003);
    const ack = await expectFrame(r, this.user, "ack", (f) => f["ref"] === ref);
    expect(ack["type"]).toBe("message.ack");
    const id = Number(ack["id"]);
    m.messages.push({
      id,
      channel: this.channel,
      sender: this.user,
      custom: this.custom,
      content,
      deleted: false,
      actions: 0,
    });
    for (const member of m.members[this.channel])
      if (m.online.has(member))
        await expectFrame(
          r,
          member,
          "message.new",
          (f) => f["type"] === "message.new" && f["id"] === id,
        );
  }
  toString = () => `send(${this.user},${this.channel},${this.custom})`;
}

// Picks the `index`th of the messages a command may name.
const pick = <A>(items: A[], index: number) =>
  items.length === 0 ? undefined : items[index % items.length];

class Edit implements Command {
  constructor(
    readonly user: User,
    readonly index: number,
  ) {}
  check = (m: Model) =>
    m.online.has(this.user) && m.messages.some((x) => !x.deleted);
  async run(m: Model, r: Real) {
    const message = pick(
      m.messages.filter((x) => !x.deleted),
      this.index,
    )!;
    const ref = randomUUID();
    const content = `edited ${randomUUID().slice(0, 8)}`;
    sendFrame(socketOf(r, this.user), {
      type: "message.update",
      ref,
      channel_id: r.channelIds[message.channel],
      message_id: message.id,
      content,
    });
    if (
      !m.members[message.channel].has(this.user) ||
      message.sender !== this.user
    )
      return refusal(r, this.user, ref, 4003);
    await expectFrame(r, this.user, "edit ack", (f) => f["ref"] === ref);
    message.content = content;
    for (const member of m.members[message.channel])
      if (m.online.has(member) && member !== this.user)
        await expectFrame(
          r,
          member,
          "message.updated",
          (f) =>
            f["type"] === "message.updated" &&
            f["id"] === message.id &&
            f["content"] === content,
        );
  }
  toString = () => `edit(${this.user},${this.index})`;
}

class Delete implements Command {
  constructor(
    readonly user: User,
    readonly index: number,
  ) {}
  check = (m: Model) =>
    m.online.has(this.user) && m.messages.some((x) => !x.deleted);
  async run(m: Model, r: Real) {
    const message = pick(
      m.messages.filter((x) => !x.deleted),
      this.index,
    )!;
    const ref = randomUUID();
    sendFrame(socketOf(r, this.user), {
      type: "message.delete",
      ref,
      channel_id: r.channelIds[message.channel],
      message_id: message.id,
    });
    const allowed =
      m.members[message.channel].has(this.user) &&
      (message.sender === this.user || m.admins[message.channel] === this.user);
    if (!allowed) return refusal(r, this.user, ref, 4003);
    message.deleted = true;
    for (const member of m.members[message.channel])
      if (m.online.has(member))
        await expectFrame(
          r,
          member,
          "message.deleted",
          (f) => f["type"] === "message.deleted" && f["id"] === message.id,
        );
  }
  toString = () => `delete(${this.user},${this.index})`;
}

class CardAction implements Command {
  constructor(
    readonly user: User,
    readonly index: number,
  ) {}
  check = (m: Model) =>
    m.online.has(this.user) && m.messages.some((x) => x.custom && !x.deleted);
  async run(m: Model, r: Real) {
    const card = pick(
      m.messages.filter((x) => x.custom && !x.deleted),
      this.index,
    )!;
    const ref = randomUUID();
    sendFrame(socketOf(r, this.user), {
      type: "card.action",
      ref,
      channel_id: r.channelIds[card.channel],
      message_id: card.id,
      action: "vote",
      data: { by: this.user },
    });
    if (!m.members[card.channel].has(this.user))
      return refusal(r, this.user, ref, 4003);
    await expectFrame(r, this.user, "card.ack", (f) => f["ref"] === ref);
    card.actions += 1;
    for (const member of m.members[card.channel])
      if (m.online.has(member))
        await expectFrame(
          r,
          member,
          "card.actioned",
          (f) => f["type"] === "card.actioned" && f["message_id"] === card.id,
        );
  }
  toString = () => `cardAction(${this.user},${this.index})`;
}

const rest = (
  r: Real,
  actor: User,
  method: string,
  path: string,
  body?: unknown,
) =>
  fetch(`${gateway.httpUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${r.tokens.get(actor)}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

class Join implements Command {
  constructor(
    readonly user: User,
    readonly channel: ChannelName,
  ) {}
  check = (m: Model) => !m.members[this.channel].has(this.user);
  async run(m: Model, r: Real) {
    const admin = m.admins[this.channel];
    m.members[this.channel].add(this.user);
    const response = await rest(
      r,
      admin,
      "POST",
      `/channels/${r.channelIds[this.channel]}/participants`,
      { user_id: userId(r, this.user), role: "member" },
    );
    expect(response.status).toBe(201);
    for (const member of m.members[this.channel])
      if (m.online.has(member))
        await expectFrame(
          r,
          member,
          "participant.joined",
          (f) =>
            f["type"] === "participant.joined" &&
            f["user_id"] === userId(r, this.user),
        );
    if (m.online.has(this.user))
      await syncChannels(r, this.user, [this.channel]);
  }
  toString = () => `join(${this.user},${this.channel})`;
}

class Leave implements Command {
  constructor(
    readonly user: User,
    readonly channel: ChannelName,
  ) {}
  check = (m: Model) =>
    m.members[this.channel].has(this.user) &&
    m.admins[this.channel] !== this.user;
  async run(m: Model, r: Real) {
    const response = await rest(
      r,
      this.user,
      "DELETE",
      `/channels/${r.channelIds[this.channel]}/participants/${userId(r, this.user)}`,
    );
    expect(response.status).toBeLessThan(300);
    m.members[this.channel].delete(this.user);
    r.views.get(this.user)?.delete(this.channel);
    for (const member of m.members[this.channel])
      if (m.online.has(member))
        await expectFrame(
          r,
          member,
          "participant.left",
          (f) =>
            f["type"] === "participant.left" &&
            f["user_id"] === userId(r, this.user),
        );
  }
  toString = () => `leave(${this.user},${this.channel})`;
}

const closed = (ws: WebSocket) =>
  new Promise<number>((resolve) =>
    ws.readyState === ws.CLOSED ? resolve(0) : ws.once("close", resolve),
  );

class Revoke implements Command {
  constructor(readonly user: User) {}
  check = () => true;
  async run(m: Model, r: Real) {
    const ws = m.online.has(this.user) ? r.sockets.get(this.user) : undefined;
    const closing = ws ? closed(ws) : undefined;
    await pool.query(
      "UPDATE sessions SET revoked_at = NOW() WHERE application_id = 'default' AND user_id = $1 AND revoked_at IS NULL",
      [userId(r, this.user)],
    );
    r.tokens.set(this.user, await generateTestJWT(userId(r, this.user)));
    if (closing) expect(await closing).toBe(4001);
    m.online.delete(this.user);
    r.sockets.delete(this.user);
  }
  toString = () => `revoke(${this.user})`;
}

class Disconnect implements Command {
  constructor(readonly user: User) {}
  check = (m: Model) => m.online.has(this.user);
  async run(m: Model, r: Real) {
    const ws = socketOf(r, this.user);
    ws.close();
    await closed(ws);
    m.online.delete(this.user);
    r.sockets.delete(this.user);
  }
  toString = () => `disconnect(${this.user})`;
}

class Reconnect implements Command {
  constructor(readonly user: User) {}
  check = (m: Model) => !m.online.has(this.user);
  async run(m: Model, r: Real) {
    await connect(m, r, this.user);
    m.online.add(this.user);
  }
  toString = () => `reconnect(${this.user})`;
}

// --- Comparison after every command ---

async function compare(m: Model, r: Real) {
  expect(r.violations).toEqual([]);
  for (const u of m.online)
    for (const c of CHANNELS)
      if (m.members[c].has(u)) {
        const seen = Object.fromEntries(r.views.get(u)?.get(c) ?? new Map());
        const expected = Object.fromEntries(
          liveMessages(m, c).map((x) => [x.id, x.content]),
        );
        expect(seen, `${u}'s view of ${c}`).toEqual(expected);
      }
  const stored = await pool.query(
    `SELECT id::int, content, is_deleted,
            coalesce(jsonb_array_length(metadata->'_actions'), 0) AS actions
       FROM messages WHERE channel_id = ANY($1::uuid[]) ORDER BY id`,
    [Object.values(r.channelIds)],
  );
  expect(stored.rows).toEqual(
    m.messages.map((x) => ({
      id: x.id,
      content: x.content,
      is_deleted: x.deleted,
      actions: x.actions,
    })),
  );
  const members = await pool.query(
    `SELECT channel_id, user_id FROM channel_participants
      WHERE channel_id = ANY($1::uuid[]) AND left_at IS NULL`,
    [Object.values(r.channelIds)],
  );
  for (const c of CHANNELS)
    expect(
      new Set(
        members.rows
          .filter((row) => row.channel_id === r.channelIds[c])
          .map((row) => row.user_id),
      ),
      `members of ${c}`,
    ).toEqual(new Set([...m.members[c]].map((u) => userId(r, u))));
}

// Runs each command, then compares every online client's view and the
// database with the model.
const checked = (command: Command): Command => ({
  check: (m) => command.check(m),
  run: async (m, r) => {
    await command.run(m, r);
    for (const ws of r.sockets.values()) takeAll(ws);
    await compare(m, r);
  },
  toString: () => command.toString(),
});

const user = fc.constantFrom(...USERS);
const channel = fc.constantFrom(...CHANNELS);
const commands = [
  fc
    .tuple(user, channel, fc.boolean())
    .map(([u, c, k]) => checked(new Send(u, c, k))),
  fc.tuple(user, fc.nat()).map(([u, i]) => checked(new Edit(u, i))),
  fc.tuple(user, fc.nat()).map(([u, i]) => checked(new Delete(u, i))),
  fc.tuple(user, fc.nat()).map(([u, i]) => checked(new CardAction(u, i))),
  fc.tuple(user, channel).map(([u, c]) => checked(new Join(u, c))),
  fc.tuple(user, channel).map(([u, c]) => checked(new Leave(u, c))),
  user.map((u) => checked(new Revoke(u))),
  user.map((u) => checked(new Disconnect(u))),
  user.map((u) => checked(new Reconnect(u))),
];

let runs = 0;

async function setUp(): Promise<{ model: Model; real: Real }> {
  const prefix = `m${++runs}-${randomUUID().slice(0, 6)}`;
  const tokens = new Map<User, string>();
  for (const u of USERS) tokens.set(u, await generateTestJWT(`${prefix}-${u}`));
  const model: Model = {
    members: { c1: new Set(["u1", "u2"]), c2: new Set(["u2", "u3"]) },
    admins: { c1: "u1", c2: "u2" },
    messages: [],
    online: new Set(),
  };
  const channelIds = {} as Record<ChannelName, string>;
  for (const c of CHANNELS) {
    const creator = model.admins[c];
    const response = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.get(creator)}`,
        "Content-Type": "application/json",
      },
      body: await fixtureBody({
        type: "model",
        participants: [...model.members[c]].map((u) => ({
          user_id: `${prefix}-${u}`,
          role: "member",
        })),
      }),
    });
    channelIds[c] = ((await response.json()) as { id: string }).id;
  }
  const real: Real = {
    prefix,
    channelIds,
    channelOf: new Map(CHANNELS.map((c) => [channelIds[c], c])),
    tokens,
    sockets: new Map(),
    views: new Map(),
    violations: [],
    memberNow: (u, c) => model.members[c].has(u),
  };
  for (const u of USERS) {
    await connect(model, real, u);
    model.online.add(u);
  }
  return { model, real };
}

describe("the gateway against a model of two applications", () => {
  it(
    "shows every online client and the database exactly what the model says, and the other application nothing",
    async () => {
      const sentinel = await createTestClient(
        gateway.wsUrl,
        await generateTestJWT("u1", SENTINEL_APP),
      );
      await waitForFrame(
        sentinel,
        (f) => f["type"] === "connection.established",
      );
      takeAll(sentinel);

      await fc.assert(
        fc.asyncProperty(
          fc.commands(commands, { maxCommands: 25 }),
          async (generated) => {
            const { model, real } = await setUp();
            try {
              await fc.asyncModelRun(() => ({ model, real }), generated);
            } finally {
              for (const ws of real.sockets.values()) ws.terminate();
            }
          },
        ),
        fuzzParameters(15),
      );

      // Nothing of the default application reached the sentinel, whose user
      // id equals u1's.
      expect(takeAll(sentinel)).toEqual([]);
      sentinel.close();
    },
    fuzzTimeout() ?? 600_000,
  );
});
