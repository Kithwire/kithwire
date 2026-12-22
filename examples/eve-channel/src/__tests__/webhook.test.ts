import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_INPUT_CUSTOM_TYPE } from "../agent-input-card";
import { kithwireChannel, WEBHOOK_PATH } from "../channel";
import type { EveRouteHandler, EveSource, WebhookClaims } from "../types";
import { createMemoryClaims } from "../webhook";
import { AGENT_ID, CHANNEL_ID, makeClient, makeMsg } from "./helpers";

const SECRET = "whsec_dGVzdC1zZWNyZXQtZm9yLWRvY3M";
const URL_BASE = "http://eve.local:2000";

/** One Eve replica in webhook mode, over its own fake Kithwire client. */
function replica(claims?: WebhookClaims, kithwire = makeClient()) {
  const routes = new Map<string, EveRouteHandler>();
  const channel = kithwireChannel({
    POST: (path, handler) => {
      routes.set(path, handler);
      return { path };
    },
    gatewayUrl: "http://kithwire.local:3100",
    tokenProvider: async () => "jwt",
    agentUserId: AGENT_ID,
    webhook: { secret: SECRET, ...(claims ? { claims } : {}) },
    createClient: () => kithwire.client,
    autoConnect: false,
  });
  const sourceCalls: unknown[][] = [];
  const from = vi.fn(
    (address: string): EveSource => ({
      send: async (...args) =>
        void sourceCalls.push(["send", address, ...args]),
      respond: async (...args) =>
        void sourceCalls.push(["respond", address, ...args]),
    }),
  );
  /** Delivers `body` as Kithwire would, signed with `secret` at `at`. */
  const deliver = (
    body: string,
    { secret = SECRET, at = Math.floor(Date.now() / 1000) } = {},
  ) => {
    const handler = routes.get(WEBHOOK_PATH);
    if (!handler) throw new Error("no webhook route");
    const mac = createHmac("sha256", secret)
      .update(`${at}.${body}`)
      .digest("hex");
    return handler(
      new Request(`${URL_BASE}${WEBHOOK_PATH}`, {
        method: "POST",
        headers: { "x-kithwire-signature": `t=${at},v1=${mac}` },
        body,
      }),
      { from },
    );
  };
  return { channel, kithwire, routes, sourceCalls, deliver };
}

/** A routing-only `message.new`, as an endpoint without `include_content` gets it. */
const messageNew = (id: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    id,
    type: "message.new",
    application_id: "demo",
    created_at: "2026-10-02T10:00:00.000Z",
    data: {
      channel_id: CHANNEL_ID,
      channel_type: "direct",
      message: {
        id: 7,
        channel_id: CHANNEL_ID,
        sender_id: "alice",
        type: "text",
        custom_type: null,
        parent_id: null,
        client_msg_id: "c-7",
        ...overrides,
      },
      offline_user_ids: [AGENT_ID],
    },
  });

const cardActioned = (id: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    id,
    type: "card.actioned",
    application_id: "demo",
    created_at: "2026-10-02T10:00:00.000Z",
    data: {
      channel_id: CHANNEL_ID,
      message: {
        id: 9,
        channel_id: CHANNEL_ID,
        sender_id: AGENT_ID,
        type: "custom",
        custom_type: AGENT_INPUT_CUSTOM_TYPE,
      },
      user_id: "alice",
      sequence: 1,
      at: "2026-10-02T10:00:00.000Z",
      ...overrides,
    },
  });

const ALICE = {
  auth: {
    authenticator: "kithwire",
    principalType: "user",
    principalId: "alice",
    attributes: { channel_id: CHANNEL_ID },
  },
};

const card = (actions: unknown[]) =>
  makeMsg({
    id: 9,
    senderId: AGENT_ID,
    type: "custom",
    customType: AGENT_INPUT_CUSTOM_TYPE,
    content: "Deploy?",
    metadata: { request_id: "req-1", _actions: actions },
  });

afterEach(() => vi.restoreAllMocks());

describe("kithwireChannel over a webhook", () => {
  it("declares the webhook route and no loopback route", () => {
    const { routes } = replica();
    expect([...routes.keys()]).toEqual([WEBHOOK_PATH]);
  });

  it("rejects a short webhook secret", () => {
    expect(() =>
      kithwireChannel({
        POST: (path) => ({ path }),
        gatewayUrl: "http://kithwire.local:3100",
        tokenProvider: async () => "jwt",
        agentUserId: AGENT_ID,
        webhook: { secret: "short" },
        autoConnect: false,
      }),
    ).toThrow(/webhook\.secret/);
  });

  it("sends a delivered Message to the session of its Channel, read as the Agent", async () => {
    const { kithwire, deliver, sourceCalls } = replica();
    kithwire.store(makeMsg({ id: 7, content: "hello eve" }));
    const response = await deliver(messageNew("evt-1"));
    expect(response.status).toBe(204);
    expect(sourceCalls).toEqual([["send", CHANNEL_ID, "hello eve", ALICE]]);
    expect(kithwire.of("connect")).toEqual([["connect", AGENT_ID]]);
    expect(kithwire.of("getMessages")).toEqual([
      ["getMessages", CHANNEL_ID, { after: 6, limit: 1 }],
    ]);
  });

  it("hands Eve a file Message's presigned attachment URL", async () => {
    const { kithwire, deliver, sourceCalls } = replica();
    kithwire.store(
      makeMsg({
        id: 7,
        type: "file",
        content: "",
        attachments: [
          {
            id: 1,
            storageKey: "kithwire-uploads/scan.pdf",
            fileName: "scan.pdf",
            mimeType: "application/pdf",
            fileSize: 10,
            url: "http://rustfs.local:9000/kithwire-uploads/scan.pdf?sig=1",
          },
        ],
      }),
    );
    await deliver(messageNew("evt-1", { type: "file" }));
    expect(sourceCalls).toEqual([
      [
        "send",
        CHANNEL_ID,
        [
          {
            type: "file",
            data: new URL(
              "http://rustfs.local:9000/kithwire-uploads/scan.pdf?sig=1",
            ),
            mediaType: "application/pdf",
            filename: "scan.pdf",
          },
        ],
        ALICE,
      ],
    ]);
  });

  it("refuses an unsigned, wrongly signed, tampered or stale delivery", async () => {
    const { kithwire, deliver, routes, sourceCalls } = replica();
    kithwire.store(makeMsg({ id: 7 }));
    const body = messageNew("evt-1");

    const unsigned = await routes.get(WEBHOOK_PATH)?.(
      new Request(`${URL_BASE}${WEBHOOK_PATH}`, { method: "POST", body }),
      { from: () => expect.unreachable() },
    );
    expect(unsigned?.status).toBe(401);
    expect(
      (await deliver(body, { secret: "whsec_another-endpoint" })).status,
    ).toBe(401);
    const stale = Math.floor(Date.now() / 1000) - 301;
    expect((await deliver(body, { at: stale })).status).toBe(401);

    const at = Math.floor(Date.now() / 1000);
    const mac = createHmac("sha256", SECRET)
      .update(`${at}.${body}`)
      .digest("hex");
    const tampered = await routes.get(WEBHOOK_PATH)?.(
      new Request(`${URL_BASE}${WEBHOOK_PATH}`, {
        method: "POST",
        headers: { "x-kithwire-signature": `t=${at},v1=${mac}` },
        body: body.replace('"alice"', '"mallory"'),
      }),
      { from: () => expect.unreachable() },
    );
    expect(tampered?.status).toBe(401);
    expect(sourceCalls).toEqual([]);
    expect(kithwire.of("getMessages")).toEqual([]);
  });

  it("answers 400 to a signed body that is no Kithwire event", async () => {
    const { deliver, sourceCalls } = replica();
    expect((await deliver("not json")).status).toBe(400);
    expect(
      (await deliver(JSON.stringify({ type: "message.new" }))).status,
    ).toBe(400);
    expect((await deliver(messageNew("evt-1", { id: "seven" }))).status).toBe(
      400,
    );
    expect(sourceCalls).toEqual([]);
  });

  it("handles a redelivered event once", async () => {
    const { kithwire, deliver, sourceCalls } = replica();
    kithwire.store(makeMsg({ id: 7 }));
    const body = messageNew("evt-1");
    expect((await deliver(body)).status).toBe(204);
    expect((await deliver(body)).status).toBe(204);
    expect(sourceCalls).toHaveLength(1);
  });

  it("two replicas sharing a claim store handle one message exactly once", async () => {
    const claims = createMemoryClaims();
    const kithwire = makeClient();
    kithwire.store(makeMsg({ id: 7, content: "once" }));
    const a = replica(claims, kithwire);
    const b = replica(claims, kithwire);
    const body = messageNew("evt-1");

    // The first delivery and its retry land on different replicas, the retry
    // while the first is still reading the Message: one runs the turn, and
    // the other is not told it ran before it has.
    const settle = kithwire.holdNextRead();
    const first = a.deliver(body);
    await vi.waitFor(() => expect(kithwire.of("getMessages")).toHaveLength(1));
    expect((await b.deliver(body)).status).toBe(409);
    settle("pass");
    expect((await first).status).toBe(204);
    expect([...a.sourceCalls, ...b.sourceCalls]).toEqual([
      ["send", CHANNEL_ID, "once", ALICE],
    ]);

    // A later retry, to either replica, starts nothing.
    await b.deliver(body);
    await a.deliver(body);
    expect([...a.sourceCalls, ...b.sourceCalls]).toHaveLength(1);

    // Another event is a new turn, on whichever replica gets it.
    kithwire.store(makeMsg({ id: 8, content: "twice" }));
    await b.deliver(messageNew("evt-2", { id: 8 }));
    expect(b.sourceCalls).toContainEqual(["send", CHANNEL_ID, "twice", ALICE]);
  });

  // Review of PR #94, finding 11: a duplicate was acknowledged as soon as
  // another delivery held the claim, so Kithwire stopped retrying while the
  // only handler could still fail.
  it("does not acknowledge a duplicate while the first delivery is being handled: if that fails, the retry runs the turn", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const claims = createMemoryClaims();
    const kithwire = makeClient();
    kithwire.store(makeMsg({ id: 7, content: "must not be lost" }));
    const a = replica(claims, kithwire);
    const b = replica(claims, kithwire);
    const body = messageNew("evt-1");

    // Replica a is reading the Message when Kithwire's retry reaches replica b.
    const settle = kithwire.holdNextRead();
    const first = a.deliver(body);
    await vi.waitFor(() => expect(kithwire.of("getMessages")).toHaveLength(1));
    const duplicate = await b.deliver(body);
    // Not a 2xx: Kithwire keeps the delivery and tries again.
    expect(duplicate.status).toBe(409);
    expect(duplicate.headers.get("retry-after")).toBe("10");

    // The first handler fails; nobody has run the turn.
    settle("fail");
    expect((await first).status).toBe(500);
    expect([...a.sourceCalls, ...b.sourceCalls]).toEqual([]);

    // Kithwire's next retry, on either replica, runs it once.
    expect((await b.deliver(body)).status).toBe(204);
    expect((await a.deliver(body)).status).toBe(204);
    expect([...a.sourceCalls, ...b.sourceCalls]).toEqual([
      ["send", CHANNEL_ID, "must not be lost", ALICE],
    ]);
  });

  it("two replicas with separate claim stores would each run the turn", async () => {
    const kithwire = makeClient();
    kithwire.store(makeMsg({ id: 7 }));
    const a = replica(undefined, kithwire);
    const b = replica(undefined, kithwire);
    await a.deliver(messageNew("evt-1"));
    await b.deliver(messageNew("evt-1"));
    expect([...a.sourceCalls, ...b.sourceCalls]).toHaveLength(2);
  });

  it("asks Kithwire to retry when handling fails, and handles the retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { kithwire, deliver, sourceCalls } = replica();
    kithwire.store(makeMsg({ id: 7, content: "after the outage" }));
    kithwire.failNextReads(1);
    const body = messageNew("evt-1");
    expect((await deliver(body)).status).toBe(500);
    expect(sourceCalls).toEqual([]);
    expect((await deliver(body)).status).toBe(204);
    expect(sourceCalls).toEqual([
      ["send", CHANNEL_ID, "after the outage", ALICE],
    ]);
  });

  it("acknowledges and drops events of a Channel the Agent is not in", async () => {
    const { kithwire, deliver, sourceCalls } = replica();
    kithwire.refuse("other-channel");
    const response = await deliver(
      JSON.stringify({
        id: "evt-1",
        type: "message.new",
        data: {
          channel_id: "other-channel",
          message: { id: 3, sender_id: "bob" },
        },
      }),
    );
    expect(response.status).toBe(204);
    expect(sourceCalls).toEqual([]);
  });

  it("drops the Agent's own Messages without reading them", async () => {
    const { kithwire, deliver, sourceCalls } = replica();
    const response = await deliver(
      messageNew("evt-1", { sender_id: AGENT_ID }),
    );
    expect(response.status).toBe(204);
    expect(sourceCalls).toEqual([]);
    expect(kithwire.of("getMessages")).toEqual([]);
  });

  it("acknowledges the event types it does not act on", async () => {
    const { deliver, sourceCalls } = replica();
    for (const type of ["message.updated", "participant.joined", "later.type"])
      expect(
        (await deliver(JSON.stringify({ id: `evt-${type}`, type, data: {} })))
          .status,
      ).toBe(204);
    expect(sourceCalls).toEqual([]);
  });

  it("does not forward the socket's message.new, which every replica receives", async () => {
    const { channel, kithwire, sourceCalls } = replica();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await channel.events["turn.started"](
      {},
      { continuation: { token: CHANNEL_ID } },
    );
    kithwire.emitMessage(makeMsg({ id: 7 }));
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sourceCalls).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("answers an Agent Input card from the card itself, on any replica", async () => {
    const claims = createMemoryClaims();
    const kithwire = makeClient();
    const asking = replica(claims, kithwire);
    const answering = replica(claims, kithwire);
    // One replica asks; nothing about the request stays in its memory.
    await asking.channel.events["input.requested"](
      {
        requests: [
          {
            requestId: "req-1",
            kind: "question",
            prompt: "Deploy?",
            options: [{ id: "yes", label: "Yes" }],
            action: { callId: "call-1", toolName: "deploy" },
          },
        ],
      },
      { continuation: { token: CHANNEL_ID } },
    );
    kithwire.store(
      card([{ user_id: "alice", action: "yes", data: {}, at: "2026-10-02" }]),
    );
    const response = await answering.deliver(cardActioned("evt-1"));
    expect(response.status).toBe(204);
    expect(answering.sourceCalls).toEqual([
      ["respond", CHANNEL_ID, [{ requestId: "req-1", optionId: "yes" }], ALICE],
    ]);
    expect(asking.sourceCalls).toEqual([]);
  });

  it("answers with the freeform text when the Card Action carries one", async () => {
    const { kithwire, deliver, sourceCalls } = replica();
    kithwire.store(
      card([
        {
          user_id: "alice",
          action: "answer",
          data: { text: "ship it" },
          at: "2026-10-02",
        },
      ]),
    );
    await deliver(cardActioned("evt-1"));
    expect(sourceCalls).toEqual([
      ["respond", CHANNEL_ID, [{ requestId: "req-1", text: "ship it" }], ALICE],
    ]);
  });

  it("answers only the first Card Action, and only on the Agent's own Agent Input cards", async () => {
    const { kithwire, deliver, sourceCalls } = replica();
    kithwire.store(card([{ user_id: "alice", action: "yes", data: {} }]));
    await deliver(cardActioned("evt-second", { sequence: 2 }));
    await deliver(cardActioned("evt-agent", { user_id: AGENT_ID }));
    await deliver(
      cardActioned("evt-other-card", {
        message: {
          id: 9,
          channel_id: CHANNEL_ID,
          sender_id: AGENT_ID,
          type: "custom",
          custom_type: "review.summary",
        },
      }),
    );
    await deliver(
      cardActioned("evt-other-sender", {
        message: {
          id: 9,
          channel_id: CHANNEL_ID,
          sender_id: "bob",
          type: "custom",
          custom_type: AGENT_INPUT_CUSTOM_TYPE,
        },
      }),
    );
    expect(sourceCalls).toEqual([]);
    expect(kithwire.of("getMessages")).toEqual([]);
  });
});

// The status a claim store answered, and the token of a granted claim.
const claimOf = async (claims: WebhookClaims, eventId: string) => {
  const claim = await claims.claim(eventId);
  if (claim.status !== "claimed")
    throw new Error(`expected a claim, got ${claim.status}`);
  return claim.token;
};
const statusOf = async (claims: WebhookClaims, eventId: string) =>
  (await claims.claim(eventId)).status;

describe("createMemoryClaims", () => {
  it("grants an event id to one delivery at a time, and again after its release", async () => {
    const claims = createMemoryClaims();
    const token = await claimOf(claims, "evt-1");
    expect(await statusOf(claims, "evt-1")).toBe("processing");
    await claims.release("evt-1", token);
    expect(await statusOf(claims, "evt-1")).toBe("claimed");
  });

  it("answers done for a completed event, whatever is released afterwards", async () => {
    const claims = createMemoryClaims();
    const token = await claimOf(claims, "evt-1");
    await claims.complete("evt-1", token);
    expect(await statusOf(claims, "evt-1")).toBe("done");
    // A duplicate's handler that lost the race must not undo it.
    await claims.release("evt-1", token);
    expect(await statusOf(claims, "evt-1")).toBe("done");
  });

  it("lets another delivery take over an event whose handler never finished, once its lease has passed", async () => {
    let now = 1_000_000;
    const claims = createMemoryClaims({ leaseMs: 60_000, now: () => now });
    await claimOf(claims, "evt-1");
    now += 59_999;
    expect(await statusOf(claims, "evt-1")).toBe("processing");
    now += 1;
    expect(await statusOf(claims, "evt-1")).toBe("claimed");
    expect(await statusOf(claims, "evt-1")).toBe("processing");
  });

  it("keeps the claim of the delivery that took over when the one it replaced lets go", async () => {
    let now = 1_000_000;
    const claims = createMemoryClaims({ leaseMs: 60_000, now: () => now });
    const first = await claimOf(claims, "evt-1");
    now += 60_000;
    const second = await claimOf(claims, "evt-1");

    // The first handler fails late: its release is no longer the claim's.
    await claims.release("evt-1", first);
    expect(await statusOf(claims, "evt-1")).toBe("processing");
    // Nor does its completion stand for the second's turn...
    await claims.complete("evt-1", first);
    expect(await statusOf(claims, "evt-1")).toBe("processing");
    // ...which the second records itself.
    await claims.complete("evt-1", second);
    expect(await statusOf(claims, "evt-1")).toBe("done");
  });

  it("forgets its oldest completed ids past its capacity", async () => {
    const claims = createMemoryClaims({ capacity: 2 });
    for (const id of ["a", "b", "c"])
      await claims.complete(id, await claimOf(claims, id));
    expect(await statusOf(claims, "c")).toBe("done");
    expect(await statusOf(claims, "b")).toBe("done");
    expect(await statusOf(claims, "a")).toBe("claimed");
  });

  // Review of PR #94 (third round), finding 5: claims taken in a burst and
  // completed afterwards all stayed remembered, past the capacity.
  it("trims to its capacity when claims taken in a burst complete", async () => {
    const claims = createMemoryClaims({ capacity: 2 });
    const ids = ["a", "b", "c", "d", "e", "f"];
    const tokens = [];
    for (const id of ids) tokens.push(await claimOf(claims, id));
    for (const [index, id] of ids.entries())
      await claims.complete(id, tokens[index]!);

    expect(await statusOf(claims, "f")).toBe("done");
    expect(await statusOf(claims, "e")).toBe("done");
    for (const id of ["a", "b", "c", "d"])
      expect(await statusOf(claims, id), id).toBe("claimed");
  });

  it("forgets completed ids before a claim still being handled", async () => {
    const claims = createMemoryClaims({ capacity: 2 });
    await claimOf(claims, "handling");
    await claims.complete("finished", await claimOf(claims, "finished"));
    await claimOf(claims, "newest");

    expect(await statusOf(claims, "handling")).toBe("processing");
    expect(await statusOf(claims, "finished")).toBe("claimed");
  });
});
