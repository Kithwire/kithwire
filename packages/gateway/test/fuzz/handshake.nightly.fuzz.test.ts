import net from "node:net";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetDatabase } from "../helpers/database";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import { createTestClient, waitForMessage } from "../helpers/ws-client";

const USER = "handshake-fuzz";
const SLOTS = 2;
const ANSWER_DEADLINE_MS = 5000;
const STATUSES = new Set([101, 400, 401, 404, 405, 429, 503]);

let gateway: TestGateway;
let token: string;
let otherToken: string;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway({ wsMaxConnectionsPerUser: SLOTS });
  token = await generateTestJWT(USER);
  otherToken = await generateTestJWT(`${USER}-other`);
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 15000);

interface Request {
  method: string;
  path: string;
  headers: Array<[string, string]>;
}

// Server frames are unmasked; wait for the full header and payload even
// when TCP splits the extended length across reads.
function hasServerFrame(frame: Buffer): boolean {
  if (frame.length < 2) return false;
  const size = frame[1]! & 0x7f;
  const headerSize = size === 127 ? 10 : size === 126 ? 4 : 2;
  if (frame.length < headerSize) return false;
  const payloadSize =
    size === 127
      ? Number(frame.readBigUInt64BE(2))
      : size === 126
        ? frame.readUInt16BE(2)
        : size;
  return frame.length >= headerSize + payloadSize;
}

// The status line of the answer, or "closed" when the socket closed first.
async function answer({ method, path, headers }: Request) {
  const socket = net.connect(
    Number(new URL(gateway.httpUrl).port),
    "127.0.0.1",
  );
  socket.on("error", () => {});
  let received = Buffer.alloc(0);
  const settled = new Promise<string>((resolve) => {
    const finish = (outcome: string) => {
      clearTimeout(deadline);
      resolve(outcome);
    };
    const deadline = setTimeout(() => finish("timeout"), ANSWER_DEADLINE_MS);
    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      const headerEnd = received.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      if (!received.toString().startsWith("HTTP/1.1 101")) {
        finish("answered");
        return;
      }
      // An upgrade is followed by connection.established or a close frame.
      // Await the complete first server frame, regardless of TCP chunking.
      if (hasServerFrame(received.subarray(headerEnd + 4))) finish("answered");
    });
    socket.once("close", () => finish("closed"));
  });
  socket.write(
    [
      `${method} ${path} HTTP/1.1`,
      "Host: localhost",
      ...headers.map(([name, value]) => `${name}: ${value}`),
      "",
      "",
    ].join("\r\n"),
  );
  const outcome = await settled;
  socket.destroy();
  const status = received.toString().match(/^HTTP\/1.1 (\d{3})/)?.[1];
  return {
    outcome,
    status: status === undefined ? undefined : Number(status),
    text: received.toString(),
  };
}

const requestArbitrary = (): fc.Arbitrary<Request> => {
  const credential = fc.constantFrom(
    token,
    otherToken,
    "not.a.jwt",
    "",
    `${token}x`,
  );
  const protocols = fc.oneof(
    credential.map((t) => `kithwire, kithwire-token.${t}`),
    credential.map((t) => `kithwire-token.${t}`),
    credential.map((t) => `kithwire, kithwire-token.${t}, kithwire-token.${t}`),
    fc.constantFrom("kithwire", "", "kithwire,,x", "chat"),
    fc.string({ maxLength: 20 }).filter((s) => !/[\r\n]/.test(s)),
  );
  const header = (name: string, values: fc.Arbitrary<string>) =>
    fc.option(
      values.map((value) => [name, value] as [string, string]),
      {
        nil: undefined,
      },
    );
  return fc
    .record({
      method: fc.constantFrom("GET", "GET", "POST", "PUT"),
      path: fc.oneof(
        fc.constant("/ws"),
        credential.map((t) => `/ws?token=${t}`),
        fc.constantFrom("/ws/", "/WS", "/other", "/health"),
      ),
      upgrade: header(
        "Upgrade",
        fc.constantFrom("websocket", "WebSocket", "h2c"),
      ),
      connection: header(
        "Connection",
        fc.constantFrom("Upgrade", "keep-alive"),
      ),
      key: header(
        "Sec-WebSocket-Key",
        fc.constantFrom("dGhlIHNhbXBsZSBub25jZQ==", "bad", ""),
      ),
      version: header(
        "Sec-WebSocket-Version",
        fc.constantFrom("13", "8", "12", "x"),
      ),
      protocol: header("Sec-WebSocket-Protocol", protocols),
      // An API key is never a WebSocket credential.
      apiKey: header(
        "Authorization",
        fc.constantFrom(`Bearer kithwire_sk_${"a".repeat(43)}`, ""),
      ),
    })
    .map(({ method, path, ...headers }) => ({
      method,
      path,
      headers: Object.values(headers).filter(
        (entry): entry is [string, string] => entry !== undefined,
      ),
    }));
};

describe("upgrade handshakes", () => {
  it(
    "answer only documented statuses, never echo a token and leak no slot",
    async () => {
      await fc.assert(
        fc.asyncProperty(requestArbitrary(), async (request) => {
          const { outcome, status, text } = await answer(request);
          expect(outcome, "the gateway neither answered nor closed").not.toBe(
            "timeout",
          );
          const toWs = request.path.split("?")[0] === "/ws";
          const upgrade =
            request.headers.some(
              ([name, value]) =>
                name === "Upgrade" && value.toLowerCase() === "websocket",
            ) &&
            request.headers.some(
              ([name, value]) =>
                name === "Connection" &&
                value
                  .toLowerCase()
                  .split(",")
                  .some((token) => token.trim() === "upgrade"),
            );
          // Node upgrades only with both headers. An Upgrade header alone
          // remains ordinary REST; real upgrades outside /ws close the socket.
          if (status === undefined) expect(toWs).toBe(false);
          else if (toWs || upgrade)
            expect(STATUSES.has(status), `status ${status}`).toBe(true);
          else if (request.method === "GET" && request.path === "/health")
            expect(status).toBe(200);
          for (const credential of [token, otherToken])
            expect(text.includes(credential), "token in the answer").toBe(
              false,
            );
        }),
        fuzzParameters(150),
      );

      expect(
        gateway.logs.filter((log) =>
          [token, otherToken].some((t) => JSON.stringify(log).includes(t)),
        ),
        "log records holding a token",
      ).toEqual([]);
      // Every slot was given back.
      const sockets = await Promise.all(
        Array.from({ length: SLOTS }, async () => {
          const ws = await createTestClient(gateway.wsUrl, token);
          await waitForMessage(ws, "connection.established");
          return ws;
        }),
      );
      for (const ws of sockets) ws.close();
    },
    fuzzTimeout() ?? 600_000,
  );
});
