import { timingSafeEqual } from "node:crypto";
import type {
  EveAuth,
  EveDispatcher,
  EveInputResponse,
  EveRouteFactory,
  EveUserContent,
} from "./types";

export const INBOUND_PATH = "/kithwire/inbound";
export const CONNECT_PATH = "/kithwire/connect";
const SECRET_HEADER = "x-kithwire-inbound-secret";

type InboundBody =
  | { op: "send"; channel_id: string; message: EveUserContent; auth: EveAuth }
  | {
      op: "respond";
      channel_id: string;
      responses: EveInputResponse[];
      auth: EveAuth;
    };

/**
 * Eve only exposes `from(address)` inside route handlers, but Kithwire delivers
 * over a WebSocket this process opens. So inbound traffic takes one hop
 * through the channel's own route: client event → POST /kithwire/inbound →
 * `from(channel_id).send()`.
 */
export function createLoopbackDispatcher(
  selfUrl: string,
  secret: string,
): EveDispatcher {
  const post = async (body: InboundBody) => {
    const res = await fetch(new URL(INBOUND_PATH, selfUrl), {
      method: "POST",
      headers: { "content-type": "application/json", [SECRET_HEADER]: secret },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Eve inbound route answered ${res.status}`);
  };
  return {
    send: (channel_id, message, auth) =>
      post({ op: "send", channel_id, message, auth }),
    respond: (channel_id, responses, auth) =>
      post({ op: "respond", channel_id, responses: [...responses], auth }),
  };
}

/** The loopback route and the connect route, both guarded by the shared secret. */
export function inboundRoutes<TRoute>(
  POST: EveRouteFactory<TRoute>,
  secret: string,
  ensureConnected: () => Promise<void>,
): TRoute[] {
  const unauthorized = () =>
    Response.json({ error: "Unauthorized" }, { status: 401 });
  return [
    POST(INBOUND_PATH, async (request, { from }) => {
      if (!isAuthorized(request, secret)) return unauthorized();
      let body: InboundBody;
      try {
        body = parseInboundBody(await request.json());
      } catch (error) {
        return Response.json(
          { error: (error as Error).message },
          { status: 400 },
        );
      }
      const source = from(body.channel_id);
      if (body.op === "send") {
        await source.send(body.message, { auth: body.auth });
      } else {
        await source.respond(body.responses, { auth: body.auth });
      }
      return new Response(null, { status: 202 });
    }),
    // Eve has no startup hook; hit this once after boot if the channel
    // module is loaded lazily in your deployment.
    POST(CONNECT_PATH, async (request) => {
      if (!isAuthorized(request, secret)) return unauthorized();
      await ensureConnected();
      return Response.json({ connected: true });
    }),
  ];
}

function isAuthorized(request: Request, secret: string): boolean {
  const given = Buffer.from(request.headers.get(SECRET_HEADER) ?? "");
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Validates a loopback body; file parts cross as JSON, so `URL`s are revived. */
export function parseInboundBody(raw: unknown): InboundBody {
  const body = record(raw, "body");
  const channel_id = text(body["channel_id"], "channel_id");
  const auth = parseAuth(body["auth"]);
  if (body["op"] === "send")
    return {
      op: "send",
      channel_id,
      message: parseMessage(body["message"]),
      auth,
    };
  if (body["op"] === "respond")
    return {
      op: "respond",
      channel_id,
      responses: list(body["responses"], "responses").map(parseResponse),
      auth,
    };
  throw new Error("op must be send or respond");
}

function parseAuth(raw: unknown): EveAuth {
  const auth = record(raw, "auth");
  const attributes = record(auth["attributes"], "auth.attributes");
  for (const value of Object.values(attributes)) {
    const valid =
      typeof value === "string" ||
      (Array.isArray(value) && value.every((v) => typeof v === "string"));
    if (!valid) throw new Error("auth.attributes must hold strings");
  }
  return {
    authenticator: text(auth["authenticator"], "auth.authenticator"),
    principalType: text(auth["principalType"], "auth.principalType"),
    principalId: text(auth["principalId"], "auth.principalId"),
    attributes: attributes as EveAuth["attributes"],
  };
}

function parseMessage(raw: unknown): EveUserContent {
  if (typeof raw === "string") return raw;
  return list(raw, "message").map((value) => {
    const part = record(value, "message part");
    if (part["type"] === "text")
      return { type: "text", text: text(part["text"], "text part") };
    if (part["type"] !== "file")
      throw new Error("message parts must be text or file");
    const filename = part["filename"];
    return {
      type: "file",
      data: new URL(text(part["data"], "file part data")),
      mediaType: text(part["mediaType"], "file part mediaType"),
      ...(typeof filename === "string" ? { filename } : {}),
    };
  });
}

function parseResponse(raw: unknown): EveInputResponse {
  const response = record(raw, "response");
  const optionId = response["optionId"];
  const answer = response["text"];
  return {
    requestId: text(response["requestId"], "response.requestId"),
    ...(typeof optionId === "string" ? { optionId } : {}),
    ...(typeof answer === "string" ? { text: answer } : {}),
  };
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function list(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be a list`);
  return value;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "")
    throw new Error(`${name} must be a non-empty string`);
  return value;
}
