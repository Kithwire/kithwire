import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { createFixturePool } from "./helpers/database";
import { metricValue } from "./helpers/metrics";
import { generateTestJWT } from "./helpers/jwt";
import { createTestClient, waitForMessage } from "./helpers/ws-client";

const DEADLINE_MS = 5000;
const VALID_KEY = "dGhlIHNhbXBsZSBub25jZQ==";
const USER = "handshake-user";
const TOKEN = await generateTestJWT(USER);

const deadline = (what: string) =>
  new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error(`${what} did not finish`)), DEADLINE_MS),
  );

const finishesInTime = (what: string, work: Promise<unknown>) =>
  Promise.race([work, deadline(what)]);

async function upgradeRequest(
  userId: string,
  overrides: Record<string, string> = {},
) {
  const headers = {
    Host: "localhost",
    Upgrade: "websocket",
    Connection: "Upgrade",
    "Sec-WebSocket-Key": VALID_KEY,
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Protocol": `kithwire, kithwire-token.${await generateTestJWT(userId)}`,
    ...overrides,
  };
  return [
    "GET /ws HTTP/1.1",
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "",
    "",
  ].join("\r\n");
}

// Sends the request as the client's last bytes, so its end is seen with it.
function rawClient(gateway: TestGateway, request: string) {
  const socket = net.connect(
    Number(new URL(gateway.httpUrl).port),
    "127.0.0.1",
  );
  socket.on("error", () => {});
  let received = "";
  socket.on("data", (chunk) => {
    received += chunk.toString();
  });
  const closed = new Promise<void>((resolve) => socket.once("close", resolve));
  socket.write(request);
  return { socket, closed, received: () => received };
}

async function connect(gateway: TestGateway, userId: string) {
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(userId),
  );
  await waitForMessage(ws, "connection.established");
  return ws;
}

const canConnect = (gateway: TestGateway, userId: string) =>
  connect(gateway, userId).then(
    (ws) => {
      ws.close();
      return true;
    },
    () => false,
  );

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
) {
  const payload = JSON.stringify(body);
  return new Promise<{ status: number | undefined; body: unknown }>(
    (resolve, reject) => {
      const request = http.request(
        url,
        {
          method: "POST",
          agent: false,
          signal: AbortSignal.timeout(DEADLINE_MS),
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            ...headers,
          },
        },
        (response) => {
          let received = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => {
            received += chunk;
          });
          response.on("error", reject);
          response.on("end", () => {
            try {
              resolve({
                status: response.statusCode,
                body: JSON.parse(received),
              });
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      request.on("error", reject);
      request.end(payload);
    },
  );
}

let gateway: TestGateway | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await gateway?.stop();
  gateway = undefined;
});

describe("a handshake that ws would refuse", () => {
  it.each([
    [
      "a key that is not base64",
      { "Sec-WebSocket-Key": "bad" },
      /^HTTP\/1.1 400 /,
    ],
    [
      "a version it does not speak",
      { "Sec-WebSocket-Version": "7" },
      /^HTTP\/1.1 400 [\s\S]*Sec-WebSocket-Version: 13, 8/i,
    ],
    [
      "a subprotocol list that does not parse",
      {
        "Sec-WebSocket-Protocol": `kithwire, kithwire, kithwire-token.${TOKEN}`,
      },
      /^HTTP\/1.1 400 /,
    ],
  ])(
    "is answered %#, without taking the user's slot or blocking shutdown",
    async (_name, refused, answer) => {
      gateway = await startTestGateway({ wsMaxConnectionsPerUser: 1 });
      const client = rawClient(gateway, await upgradeRequest(USER, refused));
      await finishesInTime("the refusal", client.closed);
      expect(client.received()).toMatch(answer);

      expect(await connect(gateway, USER).then((ws) => ws.readyState)).toBe(1);
      await finishesInTime("stop", gateway.stop());
    },
  );
});

describe("a client that is gone before the upgrade completes", () => {
  it("gives its slot back and does not block shutdown", async () => {
    gateway = await startTestGateway({ wsMaxConnectionsPerUser: 1 });
    const user = "vanishing-user";
    // The request is handled only once the server has read the client's end
    // of the connection, which is what ws then finds: a socket it destroys
    // without ever calling back.
    const emit = http.Server.prototype.emit as (
      this: http.Server,
      event: string | symbol,
      ...args: Array<any>
    ) => boolean;
    let vanished = false;
    vi.spyOn(http.Server.prototype, "emit").mockImplementation(function (
      this: http.Server,
      event: string | symbol,
      ...args: Array<any>
    ) {
      if (event !== "upgrade" || vanished)
        return emit.call(this, event, ...args);
      vanished = true;
      const socket = args[1] as net.Socket;
      socket.once("end", () => emit.call(this, event, ...args));
      socket.resume();
      return true;
    });

    const client = rawClient(gateway, await upgradeRequest(user));
    client.socket.end();
    await finishesInTime("the client's connection", client.closed);
    expect(vanished).toBe(true);

    await expect
      .poll(() => canConnect(gateway!, user), { timeout: DEADLINE_MS })
      .toBe(true);
    await finishesInTime("stop", gateway.stop());
  });
});

describe("subprotocol negotiation", () => {
  it("never selects the credential when the client does not offer kithwire", async () => {
    gateway = await startTestGateway();
    const token = await generateTestJWT(USER);
    const client = rawClient(
      gateway,
      await upgradeRequest(USER, {
        "Sec-WebSocket-Protocol": `kithwire-token.${token}`,
      }),
    );
    const head = await finishesInTime(
      "the upgrade response",
      new Promise<string>((resolve) =>
        client.socket.once("data", (chunk) => resolve(chunk.toString())),
      ),
    );
    expect(head).toMatch(/^HTTP\/1.1 101 /);
    expect(head).not.toContain(token);
    client.socket.destroy();
  });
});

describe("a request that names an upgrade but is not one", () => {
  // Shrunk from the handshake fuzzer: Upgrade: websocket with
  // Connection: keep-alive reaches the /ws route as a plain request, whose
  // upgrade fails; the failure was logged with the request line, query token
  // included.
  it("logs no credential from the request line", async () => {
    gateway = await startTestGateway();
    const token = await generateTestJWT(USER);
    const request = (
      await upgradeRequest(USER, { Connection: "keep-alive" })
    ).replace("GET /ws HTTP/1.1", `GET /ws?token=${token} HTTP/1.1`);
    const client = rawClient(gateway, request);
    await expect
      .poll(client.received, { timeout: DEADLINE_MS })
      .toMatch(/^HTTP\/1.1 400 /);
    client.socket.destroy();
    expect(
      gateway.logs.filter((log) => JSON.stringify(log).includes(token)),
    ).toEqual([]);
  });
});

describe("upgrade lifetime and responses", () => {
  it("survives TCP resets while authentication is blocked and releases admission", async () => {
    gateway = await startTestGateway({
      wsMaxConcurrentSetups: 1,
      wsMaxConnectionsPerUser: 1,
    });
    const request = await upgradeRequest(USER);
    const pool = createFixturePool();
    const lock = await pool.connect();
    let client: ReturnType<typeof rawClient> | undefined;
    try {
      await lock.query("BEGIN");
      await lock.query("LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE");
      client = rawClient(gateway, request);
      await expect
        .poll(() =>
          metricValue(gateway!.httpUrl, "kithwire_ws_connection_setups"),
        )
        .toBe(1);
      client.socket.resetAndDestroy();
      await client.closed;
      await expect
        .poll(() =>
          metricValue(gateway!.httpUrl, "kithwire_ws_connection_setups"),
        )
        .toBe(0);
    } finally {
      client?.socket.destroy();
      await lock.query("ROLLBACK");
      lock.release();
      await pool.end();
    }
    expect(await canConnect(gateway, USER)).toBe(true);
    expect((await fetch(`${gateway.httpUrl}/health`)).status).toBe(200);
  });

  it("survives repeated TCP resets after unauthenticated refusals", async () => {
    gateway = await startTestGateway({});
    const request = await upgradeRequest(USER, {
      "Sec-WebSocket-Protocol": "kithwire",
    });
    for (let i = 0; i < 25; i++) {
      const client = rawClient(gateway, request);
      try {
        await finishesInTime(
          "401",
          new Promise<void>((resolve) =>
            client.socket.once("data", () => {
              client.socket.resetAndDestroy();
              resolve();
            }),
          ),
        );
        await client.closed;
        expect(client.received()).toMatch(/^HTTP\/1.1 401 /);
      } finally {
        client.socket.destroy();
      }
    }
    expect(
      await metricValue(gateway.httpUrl, "kithwire_ws_connection_setups"),
    ).toBe(0);
    expect(await canConnect(gateway, USER)).toBe(true);
  });

  it.each([
    ["/health", 200],
    ["/ws", 404],
  ] as const)("routes h2c upgrades on %s through HTTP", async (url, status) => {
    gateway = await startTestGateway({});
    const request = (
      await upgradeRequest(USER, {
        Upgrade: "h2c",
        Connection: "Upgrade, HTTP2-Settings, close",
      })
    ).replace("GET /ws ", `GET ${url} `);
    const client = rawClient(gateway, request);
    try {
      await finishesInTime("HTTP response", client.closed);
      expect(client.received()).toMatch(new RegExp(`^HTTP/1.1 ${status} `));
      if (url === "/health") {
        expect(client.received()).toMatch(/content-type: application\/json/i);
        expect(client.received()).toContain('{"status":"ok"}');
      }
    } finally {
      client.socket.destroy();
    }
  });

  it("preserves REST JSON bodies with h2c upgrade headers", async () => {
    gateway = await startTestGateway({});
    const body = {
      type: "h2c-body-parity",
      metadata: { marker: "request body survived" },
      participants: [{ user_id: USER, role: "member" }],
    };
    const headers = { Authorization: `Bearer ${TOKEN}` };
    const plain = await postJson(`${gateway.httpUrl}/channels`, body, headers);
    expect(plain.status).toBe(201);
    expect(plain.body).toMatchObject(body);

    const upgrade = await postJson(`${gateway.httpUrl}/channels`, body, {
      ...headers,
      Connection: "Upgrade, HTTP2-Settings",
      Upgrade: "h2c",
      "HTTP2-Settings": "AAMAAABkAAQAAP__",
    });
    expect(upgrade.status).toBe(plain.status);
    expect(upgrade.body).toMatchObject(body);
  }, 10_000);

  it("logs frame application identity", async () => {
    gateway = await startTestGateway({});
    const client = await connect(gateway, USER);
    client.send(
      JSON.stringify({
        type: "message.send",
        channel_id: crypto.randomUUID(),
        content: "test",
        ref: "log-parity",
        client_msg_id: crypto.randomUUID(),
      }),
    );
    await waitForMessage(client, "error");
    const rejected = gateway.logs.find((log) => log["message"] === "rejected");
    expect(rejected).toMatchObject({
      userId: USER,
      annotations: { applicationId: "default" },
    });
    client.close();
  });

  it("logs failed setup and cuts off its unanswered close during shutdown", async () => {
    gateway = await startTestGateway({});
    const request = await upgradeRequest(USER);
    const pool = createFixturePool();
    let client: ReturnType<typeof rawClient> | undefined;
    try {
      await pool.query(
        "ALTER TABLE channel_participants RENAME TO participants_handshake_fault",
      );
      client = rawClient(gateway, request);
      await expect
        .poll(() =>
          gateway!.logs.some(
            (log) => log["message"] === "Connection setup failed",
          ),
        )
        .toBe(true);
      await expect
        .poll(() =>
          gateway!.logs.filter((log) => log["message"] === "WebSocket closed"),
        )
        .toMatchObject([
          { userId: USER, annotations: { applicationId: "default" } },
        ]);
      expect(client.received()).toMatch(/^HTTP\/1.1 101 /);
      const started = performance.now();
      await Promise.race([
        gateway.stop(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("shutdown exceeded close cutoff")),
            4000,
          ),
        ),
      ]);
      await client.closed;
      expect(performance.now() - started).toBeLessThan(4000);
    } finally {
      client?.socket.destroy();
      await pool.query(
        "ALTER TABLE participants_handshake_fault RENAME TO channel_participants",
      );
      await pool.end();
    }
  }, 10_000);

  it("answers malformed handshakes as text/plain", async () => {
    gateway = await startTestGateway({});
    const client = rawClient(
      gateway,
      await upgradeRequest(USER, { "Sec-WebSocket-Key": "bad" }),
    );
    await finishesInTime("handshake rejection", client.closed);
    expect(client.received()).toMatch(/^HTTP\/1.1 400 /);
    expect(client.received()).toMatch(/content-type: text\/plain/i);
  });

  it("answers a pre-upgrade defect with the JSON internal error", async () => {
    gateway = await startTestGateway({});
    const request = await upgradeRequest(USER);
    const pool = createFixturePool();
    try {
      await pool.query(
        "ALTER TABLE sessions RENAME TO sessions_handshake_fault",
      );
      const client = rawClient(gateway, request);
      try {
        await finishesInTime("defect response", client.closed);
        expect(client.received()).toMatch(/^HTTP\/1.1 500 /);
        expect(client.received()).toMatch(/content-type: application\/json/i);
        expect(client.received()).toContain(
          '{"error":"Internal server error"}',
        );
      } finally {
        client.socket.destroy();
      }
    } finally {
      await pool.query(
        "ALTER TABLE sessions_handshake_fault RENAME TO sessions",
      );
      await pool.end();
    }
  });
});
