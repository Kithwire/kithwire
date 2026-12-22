import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { answerId, createWebhookAgent } from "../webhook-agent";

const SECRET = "whsec_dGVzdC1zZWNyZXQtZm9yLWRvY3M";
const NOW = 1_700_000_000;
const GATEWAY = "http://kithwire.local:3100";

interface Sent {
  method: string;
  path: string;
  authorization: string | null;
  body: unknown;
}

/** A gateway that holds one Channel's Messages and refuses every other Channel. */
function fakeGateway(messages: Array<{ id: number; content: string }>) {
  const requests: Sent[] = [];
  const posted = new Map<string, number>();
  let outages = 0;
  const fetchFake: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({
      method,
      path: url.pathname + url.search,
      authorization: new Headers(init?.headers).get("authorization"),
      body,
    });
    if (outages > 0) {
      outages--;
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    if (!url.pathname.startsWith("/channels/c-1/"))
      return Response.json({ error: "Not a participant" }, { status: 403 });
    if (method === "GET") {
      const after = Number(url.searchParams.get("after"));
      return Response.json({
        messages: messages.filter((m) => m.id > after).slice(0, 1),
        has_more: false,
      });
    }
    const key = (body as { client_msg_id: string }).client_msg_id;
    const stored = posted.get(key);
    if (stored !== undefined)
      return Response.json({ error: "Duplicate", id: stored }, { status: 409 });
    posted.set(key, 100 + posted.size);
    return Response.json({ id: posted.get(key) }, { status: 201 });
  };
  return {
    fetch: fetchFake,
    requests,
    posts: () => requests.filter((request) => request.method === "POST"),
    failNext: (count: number) => {
      outages = count;
    },
  };
}

const agentOver = (gateway: ReturnType<typeof fakeGateway>) =>
  createWebhookAgent({
    secret: SECRET,
    gatewayUrl: GATEWAY,
    agentUserId: "agent-eve",
    session: async () => "agent-session",
    answer: (content) => `You said: ${content}`,
    fetch: gateway.fetch,
    now: () => NOW * 1000,
  });

const event = (id: string, message: Record<string, unknown>, channel = "c-1") =>
  JSON.stringify({
    id,
    type: "message.new",
    application_id: "demo",
    created_at: "2023-11-14T22:13:20.000Z",
    data: {
      channel_id: channel,
      message: { channel_id: channel, sender_id: "alice", ...message },
      offline_user_ids: ["agent-eve"],
    },
  });

const signed = (body: string, secret = SECRET, at = NOW) => ({
  "x-kithwire-signature": `t=${at},v1=${createHmac("sha256", secret)
    .update(`${at}.${body}`)
    .digest("hex")}`,
});

describe("webhook Agent", () => {
  it("answers a new Message over REST as the Agent, with no socket", async () => {
    const gateway = fakeGateway([{ id: 7, content: "hello" }]);
    const body = event("evt-1", { id: 7 });
    const answer = await agentOver(gateway)(signed(body), body);
    expect(answer).toEqual({ status: 204, outcome: "answered message 7" });
    expect(gateway.requests).toEqual([
      {
        method: "GET",
        path: "/channels/c-1/messages?after=6&limit=1",
        authorization: "Bearer agent-session",
        body: undefined,
      },
      {
        method: "POST",
        path: "/channels/c-1/messages",
        authorization: "Bearer agent-session",
        body: {
          client_msg_id: answerId("evt-1"),
          type: "text",
          content: "You said: hello",
        },
      },
    ]);
  });

  it("says nothing twice when two replicas get the same event", async () => {
    const gateway = fakeGateway([{ id: 7, content: "hello" }]);
    const body = event("evt-1", { id: 7 });
    // Two processes, no shared state: only the gateway knows both.
    const first = await agentOver(gateway)(signed(body), body);
    const second = await agentOver(gateway)(signed(body), body);
    expect(first.outcome).toBe("answered message 7");
    expect(second).toEqual({
      status: 204,
      outcome: "already answered message 7",
    });
    expect(
      new Set(
        gateway
          .posts()
          .map(
            (post) => (post.body as { client_msg_id: string }).client_msg_id,
          ),
      ).size,
    ).toBe(1);
  });

  it("asks for a retry when the gateway is unavailable, then answers once", async () => {
    const gateway = fakeGateway([{ id: 7, content: "hello" }]);
    const agent = agentOver(gateway);
    const body = event("evt-1", { id: 7 });
    gateway.failNext(1);
    expect((await agent(signed(body), body)).status).toBe(500);
    expect((await agent(signed(body), body)).outcome).toBe(
      "answered message 7",
    );
    expect(gateway.posts()).toHaveLength(1);
  });

  it("refuses a delivery whose signature does not verify", async () => {
    const gateway = fakeGateway([{ id: 7, content: "hello" }]);
    const agent = agentOver(gateway);
    const body = event("evt-1", { id: 7 });
    for (const headers of [
      {},
      signed(body, "whsec_another-endpoint"),
      signed(body, SECRET, NOW - 301),
      signed(body.replace("alice", "mallory")),
    ])
      expect((await agent(headers, body)).status).toBe(401);
    expect(gateway.requests).toEqual([]);
  });

  it("ignores its own Messages, other Channels and other events", async () => {
    const gateway = fakeGateway([{ id: 7, content: "hello" }]);
    const agent = agentOver(gateway);
    const own = event("evt-1", { id: 8, sender_id: "agent-eve" });
    const elsewhere = event("evt-2", { id: 3 }, "c-other");
    const other = JSON.stringify({ id: "evt-3", type: "participant.left" });
    for (const body of [own, elsewhere, other])
      expect((await agent(signed(body), body)).status).toBe(204);
    expect(gateway.posts()).toEqual([]);
  });
});

describe("answerId", () => {
  it("is a UUID that depends only on the event id", () => {
    expect(answerId("evt-1")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(answerId("evt-1")).toBe(answerId("evt-1"));
    expect(answerId("evt-1")).not.toBe(answerId("evt-2"));
  });
});
