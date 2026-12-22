interface HandshakeRejected {
  readonly status: number;
  readonly message: string;
  readonly headers: Record<string, string>;
}

interface HandshakeRequest {
  readonly method: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

interface Rule {
  readonly status: number;
  readonly message: string;
  readonly headers?: Record<string, string>;
  readonly holds: (request: HandshakeRequest) => boolean;
}

const KEY = /^[+/0-9A-Za-z]{22}==$/;
const TOKEN = "[!#$%&'*+\\-.^_`|~0-9A-Za-z]+";
const PROTOCOL_LIST = new RegExp(`^${TOKEN}(?:[ \\t]*,[ \\t]*${TOKEN})*$`);

const validProtocols = (header: string): boolean => {
  if (!PROTOCOL_LIST.test(header)) return false;
  const names = header.split(",").map((name) => name.trim());
  return new Set(names).size === names.length;
};

// A request `ws` refuses is refused here first, with the status and message
// `ws` would answer, so that it never takes a slot or reaches an upgrade that
// cannot complete: `WebSocketServer.handleUpgrade` then answers the client
// itself and never calls back, which leaves the upgrade waiting forever. The
// rules follow `handleUpgrade` in ws's `lib/websocket-server.js` and the
// subprotocol grammar in `lib/subprotocol.js`. We omit checks that depend
// on more than the request. The options `path`,
// `verifyClient` and `perMessageDeflate` are not configured (add the
// Sec-WebSocket-Extensions rule with the option), `completeUpgrade`'s 503 needs
// a closing server and its destroy a closed socket (see upgrade-handler.ts).
// test/upgrade-handshake.test.ts runs both sides on the same requests.
const RULES: ReadonlyArray<Rule> = [
  {
    status: 405,
    message: "Invalid HTTP method",
    holds: ({ method }) => method === "GET",
  },
  {
    status: 400,
    message: "Invalid Upgrade header",
    holds: ({ headers }) => headers["upgrade"]?.toLowerCase() === "websocket",
  },
  {
    status: 400,
    message: "Missing or invalid Sec-WebSocket-Key header",
    holds: ({ headers }) => KEY.test(headers["sec-websocket-key"] ?? ""),
  },
  {
    status: 400,
    message: "Missing or invalid Sec-WebSocket-Version header",
    headers: { "Sec-WebSocket-Version": "13, 8" },
    holds: ({ headers }) => {
      const version = headers["sec-websocket-version"];
      return version === "13" || version === "8";
    },
  },
  {
    status: 400,
    message: "Invalid Sec-WebSocket-Protocol header",
    holds: ({ headers }) => {
      const protocols = headers["sec-websocket-protocol"];
      return protocols === undefined || validProtocols(protocols);
    },
  },
];

export const handshakeRejection = (
  request: HandshakeRequest,
): HandshakeRejected | undefined => {
  const broken = RULES.find((rule) => !rule.holds(request));
  return broken
    ? {
        status: broken.status,
        message: broken.message,
        headers: broken.headers ?? {},
      }
    : undefined;
};
