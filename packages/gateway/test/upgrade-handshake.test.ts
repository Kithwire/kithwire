import { Duplex } from "node:stream";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { WebSocketServer } from "ws";
import { describe, expect, it } from "vitest";
import { handshakeRejection } from "../src/ws/handshake";

const KEY = "dGhlIHNhbXBsZSBub25jZQ==";
const VALID_HEADERS: Record<string, string> = {
  upgrade: "websocket",
  connection: "Upgrade",
  "sec-websocket-key": KEY,
  "sec-websocket-version": "13",
  "sec-websocket-protocol": "kithwire, kithwire-token.a.b-c_d",
};

const without = (name: string) => {
  const { [name]: _, ...rest } = VALID_HEADERS;
  return rest;
};

interface Case {
  readonly name: string;
  readonly method?: string;
  readonly headers: Record<string, string>;
}

const CASES: ReadonlyArray<Case> = [
  { name: "a valid request", headers: VALID_HEADERS },
  { name: "another method", method: "POST", headers: VALID_HEADERS },
  { name: "no Upgrade header", headers: without("upgrade") },
  {
    name: "another Upgrade value",
    headers: { ...VALID_HEADERS, upgrade: "h2c" },
  },
  {
    name: "Upgrade in capitals",
    headers: { ...VALID_HEADERS, upgrade: "WebSocket" },
  },
  { name: "no key", headers: without("sec-websocket-key") },
  {
    name: "a key that is not base64",
    headers: { ...VALID_HEADERS, "sec-websocket-key": "bad" },
  },
  {
    name: "a key of the wrong length",
    headers: {
      ...VALID_HEADERS,
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25j==",
    },
  },
  {
    name: "a key with a foreign character",
    headers: {
      ...VALID_HEADERS,
      "sec-websocket-key": "dGhlIHNhbXBsZSBub2!jZQ==",
    },
  },
  {
    name: "a key without padding",
    headers: {
      ...VALID_HEADERS,
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQAA",
    },
  },
  { name: "no version", headers: without("sec-websocket-version") },
  {
    name: "version 12",
    headers: { ...VALID_HEADERS, "sec-websocket-version": "12" },
  },
  {
    name: "version 8",
    headers: { ...VALID_HEADERS, "sec-websocket-version": "8" },
  },
  {
    name: "a version that is not a number",
    headers: { ...VALID_HEADERS, "sec-websocket-version": "abc" },
  },
  {
    name: "version 13 written as 0xd",
    headers: { ...VALID_HEADERS, "sec-websocket-version": "0xd" },
  },
  {
    name: "version 13 written as 13.0",
    headers: { ...VALID_HEADERS, "sec-websocket-version": "13.0" },
  },
  {
    name: "version 8 with a leading zero",
    headers: { ...VALID_HEADERS, "sec-websocket-version": "08" },
  },
  { name: "no subprotocols", headers: without("sec-websocket-protocol") },
  {
    name: "an empty subprotocol header",
    headers: { ...VALID_HEADERS, "sec-websocket-protocol": "" },
  },
  {
    name: "a subprotocol with a space inside",
    headers: { ...VALID_HEADERS, "sec-websocket-protocol": "a b" },
  },
  {
    name: "an empty subprotocol",
    headers: { ...VALID_HEADERS, "sec-websocket-protocol": "a,,b" },
  },
  {
    name: "a trailing comma",
    headers: { ...VALID_HEADERS, "sec-websocket-protocol": "a," },
  },
  {
    name: "a duplicated subprotocol",
    headers: { ...VALID_HEADERS, "sec-websocket-protocol": "a, b, a" },
  },
  {
    name: "a subprotocol with a foreign character",
    headers: { ...VALID_HEADERS, "sec-websocket-protocol": "a;b" },
  },
  {
    name: "tab separators",
    headers: { ...VALID_HEADERS, "sec-websocket-protocol": "a,\tb\t,c" },
  },
];

// What ws answers the request: the status line and headers it writes to the
// socket, or 101 when it upgrades.
function wsAnswer({ method = "GET", headers }: Case) {
  const wss = new WebSocketServer({ noServer: true });
  let written = "";
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      written += chunk.toString();
      done();
    },
  });
  let upgraded = false;
  wss.handleUpgrade(
    { method, headers, url: "/ws" } as never,
    socket,
    Buffer.alloc(0),
    (ws) => {
      upgraded = true;
      ws.terminate();
    },
  );
  socket.destroy();
  const status = upgraded
    ? 101
    : Number(written.match(/^HTTP\/1.1 (\d+)/)?.[1]);
  return {
    status,
    versionHeader: written.match(/^Sec-WebSocket-Version: (.*)\r$/m)?.[1],
  };
}

const ourAnswer = ({ method = "GET", headers }: Case) => {
  const failure = handshakeRejection({ method, headers });
  if (!failure) return { status: 101, versionHeader: undefined };
  return {
    status: failure.status,
    versionHeader: failure.headers["Sec-WebSocket-Version"],
  };
};

describe("the handshake check", () => {
  it.each(CASES)("answers $name as ws does", (testCase) => {
    expect(ourAnswer(testCase)).toEqual(wsAnswer(testCase));
  });
});

// Header values close to what ws checks, and anything else.
const pick = <A>(...values: A[]) => fc.constantFrom(...values);
const headerValue = (...near: string[]) =>
  fc.option(fc.oneof(pick(...near), fc.string({ maxLength: 30 })), {
    nil: undefined,
  });
const protocolToken = fc.oneof(
  pick("kithwire", "kithwire-token.a.b-c_d", "x", "a;b", "", " "),
  fc.stringMatching(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,6}$/),
);
const generatedCase: fc.Arbitrary<Case> = fc
  .record({
    method: pick("GET", "POST", "get", "HEAD"),
    upgrade: headerValue("websocket", "WebSocket", "websocket, h2c", "h2c"),
    key: headerValue(KEY, "dGhlIHNhbXBsZSBub25jZQ", "AAAAAAAAAAAAAAAAAAAAAA=="),
    version: headerValue("13", "8", "0xd", "13.0", " 13", "13,8", "-13"),
    protocols: fc.option(
      fc
        .array(protocolToken, { maxLength: 4 })
        .chain((tokens) =>
          pick(",", ", ", " ,", ",\t", ",,").map((separator) =>
            tokens.join(separator),
          ),
        ),
      { nil: undefined },
    ),
  })
  .map(({ method, upgrade, key, version, protocols }) => ({
    name: "generated",
    method,
    headers: Object.fromEntries(
      Object.entries({
        connection: "Upgrade",
        upgrade,
        "sec-websocket-key": key,
        "sec-websocket-version": version,
        "sec-websocket-protocol": protocols,
      }).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
  }));

describe("the handshake check on generated requests", () => {
  it(
    "answers every request as ws does",
    () => {
      fc.assert(
        fc.property(generatedCase, (testCase) => {
          expect(ourAnswer(testCase)).toEqual(wsAnswer(testCase));
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});
