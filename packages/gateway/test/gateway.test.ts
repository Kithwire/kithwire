import { fixtureBody } from "./helpers/fixture-body";
import { WebSocketTransport } from "../../core/src/transport/websocket-transport";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { generateTestJWT } from "./helpers/jwt";
import {
  createTestClient,
  waitForMessage,
  sendFrame,
} from "./helpers/ws-client";

interface ChannelBody {
  id: string;
  type: string;
  participants: unknown[];
}

interface MessagePageBody {
  messages: Array<{ content: string }>;
}

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 10000);

async function authHeader(userId: string) {
  return { Authorization: `Bearer ${await generateTestJWT(userId)}` };
}

describe("REST API", () => {
  it("POST /channels creates a channel with participants", async () => {
    const res = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: {
        ...(await authHeader("user1")),
        "Content-Type": "application/json",
      },
      body: await fixtureBody({
        type: "test",
        participants: [
          { user_id: "user1", role: "admin" },
          { user_id: "user2", role: "member" },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as ChannelBody;
    expect(body.type).toBe("test");
    expect(body.participants).toHaveLength(2);
  });

  it("GET /channels/:id returns channel details", async () => {
    // First create a channel
    const createRes = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: {
        ...(await authHeader("user1")),
        "Content-Type": "application/json",
      },
      body: await fixtureBody({
        type: "gettest",
        participants: [{ user_id: "user1", role: "admin" }],
      }),
    });
    const created = (await createRes.json()) as ChannelBody;

    const res = await fetch(`${gateway.httpUrl}/channels/${created.id}`, {
      headers: await authHeader("user1"),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ChannelBody;
    expect(body.id).toBe(created.id);
  });

  it("GET /channels/:id/messages returns paginated history", async () => {
    // Create channel and insert a message
    const createRes = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: {
        ...(await authHeader("msguser")),
        "Content-Type": "application/json",
      },
      body: await fixtureBody({
        type: "msgtest",
        participants: [{ user_id: "msguser", role: "admin" }],
      }),
    });
    const channel = (await createRes.json()) as ChannelBody;

    await fetch(`${gateway.httpUrl}/channels/${channel.id}/messages`, {
      method: "POST",
      headers: {
        ...(await authHeader("msguser")),
        "Content-Type": "application/json",
      },
      body: await fixtureBody({
        type: "text",
        content: "Hello from REST",
        client_msg_id: crypto.randomUUID(),
      }),
    });

    const res = await fetch(
      `${gateway.httpUrl}/channels/${channel.id}/messages`,
      {
        headers: await authHeader("msguser"),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as MessagePageBody;
    expect(body.messages.length).toBeGreaterThanOrEqual(1);
    expect(body.messages[0]?.content).toBe("Hello from REST");
  });

  it("rate limiting is enforced at WS level, not REST", () => {
    // Rate limiting is tested in the WebSocket describe block below.
    // REST endpoints rely on standard HTTP rate limiting at the gateway/LB layer.
  });
});

describe("WebSocket", () => {
  let channelId: string;

  beforeAll(async () => {
    // Create a channel for WS tests
    const res = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: {
        ...(await authHeader("wsuser1")),
        "Content-Type": "application/json",
      },
      body: await fixtureBody({
        type: "wstest",
        participants: [
          { user_id: "wsuser1", role: "admin" },
          { user_id: "wsuser2", role: "member" },
        ],
      }),
    });
    const body = (await res.json()) as ChannelBody;
    channelId = body.id;
  });

  it("connects with valid JWT and receives connection.established", async () => {
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("wsuser1"),
    );
    const msg = await waitForMessage(ws, "connection.established");
    expect(msg["user_id"]).toBe("wsuser1");
    expect(msg["connected_at"]).toBeTruthy();
    ws.close();
  });

  it("rejects connection with invalid JWT", async () => {
    const ws = await createTestClient(gateway.wsUrl, "invalid-token");
    const code = await new Promise<number>((resolve) =>
      ws.once("close", resolve),
    );
    expect(code).toBe(4001);
  });

  it("message.send returns message.ack", async () => {
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("wsuser1"),
    );
    await waitForMessage(ws, "connection.established");

    const clientMsgId = crypto.randomUUID();
    sendFrame(ws, {
      type: "message.send",
      ref: "ref-1",
      channel_id: channelId,
      msg_type: "text",
      content: "Hello via WS",
      client_msg_id: clientMsgId,
    });

    const ack = await waitForMessage(ws, "message.ack");
    expect(ack["ref"]).toBe("ref-1");
    expect(ack["channel_id"]).toBe(channelId);
    expect(ack["client_msg_id"]).toBe(clientMsgId);
    expect(ack["id"]).toBeTruthy();
    expect(ack["created_at"]).toBeTruthy();
    ws.close();
  });

  it("two clients: client A sends → client B receives message.new", async () => {
    const ws1 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("wsuser1"),
    );
    await waitForMessage(ws1, "connection.established");

    const ws2 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("wsuser2"),
    );
    await waitForMessage(ws2, "connection.established");

    // connection.established follows registration and the membership recheck.
    const clientMsgId = crypto.randomUUID();
    sendFrame(ws1, {
      type: "message.send",
      ref: "ref-fanout",
      channel_id: channelId,
      msg_type: "text",
      content: "Fan-out test",
      client_msg_id: clientMsgId,
    });

    // Client 1 should get ack
    const ack = await waitForMessage(ws1, "message.ack");
    expect(ack["ref"]).toBe("ref-fanout");

    // Client 2 should get message.new via PG NOTIFY
    const newMsg = await waitForMessage(ws2, "message.new");
    expect(newMsg["channel_id"]).toBe(channelId);
    expect(newMsg["content"]).toBe("Fan-out test");
    expect(newMsg["sender_id"]).toBe("wsuser1");

    ws1.close();
    ws2.close();
  });

  it("sync.request returns messages after last_msg_id", async () => {
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("wsuser1"),
    );
    await waitForMessage(ws, "connection.established");

    sendFrame(ws, {
      type: "sync.request",
      channels: [{ channel_id: channelId, last_msg_id: 0 }],
    });

    const syncResp = await waitForMessage(ws, "sync.response");
    expect(syncResp["channel_id"]).toBe(channelId);
    expect(Array.isArray(syncResp["messages"])).toBe(true);
    const msgs = syncResp["messages"] as unknown[];
    expect(msgs.length).toBeGreaterThan(0);

    ws.close();
  });

  it("rate limiting rejects excess messages with code 4029", async () => {
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("ratelimituser"),
    );
    // ratelimituser isn't a participant — so they'll get 4003 not 4029
    // Let's test with an actual participant using a burst
    ws.close();

    // Create a dedicated channel for rate limit test
    const res = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: {
        ...(await authHeader("rluser")),
        "Content-Type": "application/json",
      },
      body: await fixtureBody({
        type: "rltest",
        participants: [{ user_id: "rluser", role: "admin" }],
      }),
    });
    const ch = (await res.json()) as ChannelBody;

    const ws2 = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("rluser"),
    );
    await waitForMessage(ws2, "connection.established");

    // 32 messages at once; the limit is 30 a minute.
    for (let i = 0; i < 32; i++) {
      sendFrame(ws2, {
        type: "message.send",
        ref: `rl-${i}`,
        channel_id: ch.id,
        msg_type: "text",
        content: `rate limit test ${i}`,
        client_msg_id: crypto.randomUUID(),
      });
    }

    for (let i = 0; i < 30; i++) await waitForMessage(ws2, "message.ack");
    for (let i = 0; i < 2; i++)
      expect(await waitForMessage(ws2, "error")).toMatchObject({ code: 4029 });
    ws2.close();
  }, 15000);
});

describe("WebSocket token transport", () => {
  it("rejects URL credentials by default", async () => {
    await expect(
      createTestClient(gateway.wsUrl, await generateTestJWT("url-user"), true),
    ).rejects.toThrow();
  });

  it("accepts URL credentials only with the compatibility flag", async () => {
    const legacy = await startTestGateway({ wsAllowQueryToken: true });
    try {
      const ws = await createTestClient(
        legacy.wsUrl,
        await generateTestJWT("legacy-user"),
        true,
      );
      expect(
        (await waitForMessage(ws, "connection.established"))["user_id"],
      ).toBe("legacy-user");
      ws.close();
    } finally {
      await legacy.stop();
    }
  });
});

describe("SDK transport authentication", () => {
  it("shared SDK transport connects without credentials in its URL", async () => {
    const OriginalWebSocket = globalThis.WebSocket;
    const urls: string[] = [];
    class ObservedWebSocket extends WebSocket {
      constructor(url: string, protocols?: string[]) {
        urls.push(url);
        super(url, protocols);
      }
    }
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      writable: true,
      value: ObservedWebSocket,
    });
    const transport = new WebSocketTransport();
    try {
      const connected = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("SDK handshake timed out")),
          3000,
        );
        transport.onFrame((frame) => {
          if (frame.type === "connection.established") {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      transport.connect(gateway.wsUrl, await generateTestJWT("sdk-shared"));
      await connected;
      expect(urls).toEqual([gateway.wsUrl]);
    } finally {
      transport.disconnect();
      Object.defineProperty(globalThis, "WebSocket", {
        configurable: true,
        writable: true,
        value: OriginalWebSocket,
      });
    }
  });
});

it("enforces a configured per-user WebSocket connection limit", async () => {
  const limited = await startTestGateway({ wsMaxConnectionsPerUser: 1 });
  try {
    const ws = await createTestClient(
      limited.wsUrl,
      await generateTestJWT("limited-user"),
    );
    await waitForMessage(ws, "connection.established");
    await expect(
      createTestClient(limited.wsUrl, await generateTestJWT("limited-user")),
    ).rejects.toThrow();
    ws.close();
  } finally {
    await limited.stop();
  }
});

it("exposes live metrics and structured request/connection correlations", async () => {
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("observed-user"),
  );
  await waitForMessage(ws, "connection.established");
  const res = await fetch(`${gateway.httpUrl}/metrics`, {
    headers: await authHeader("observed-user"),
  });
  expect(res.status).toBe(200);
  const body = await res.text();
  for (const name of [
    "kithwire_ws_connections",
    "kithwire_messages_sent_total",
    "kithwire_notify_broadcast_seconds",
    "kithwire_rate_limit_rejections_total",
    "kithwire_listener_reconnects_total",
    "kithwire_db_query_seconds",
  ])
    expect(body).toContain(name);
  expect(body).not.toContain("kithwire_pool_wait_seconds");
  expect(body).toMatch(/kithwire_ws_connections [1-9]/);
  expect(body).toMatch(/kithwire_messages_sent_total [1-9]/);
  expect(body).toMatch(/kithwire_db_query_seconds_count [1-9]/);
  const connection = gateway.logs.find(
    (entry) =>
      entry.userId === "observed-user" &&
      entry.message === "WebSocket connected",
  );
  expect(connection?.connId).toEqual(expect.any(String));
  // The request is logged once its response has been sent.
  await expect
    .poll(
      () =>
        gateway.logs.find(
          (entry) =>
            entry.userId === "observed-user" &&
            entry.message === "Sent HTTP response" &&
            (entry.annotations as Record<string, unknown>)["http.url"] ===
              "/metrics",
        )?.requestId,
    )
    .toEqual(expect.any(String));
  ws.close();
});
