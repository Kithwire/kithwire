import { ErrorCodes, ProtocolError } from "@kithwire/chat-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONNECT_PATH, INBOUND_PATH, kithwireChannel } from "../channel";
import { UndeliveredMessageError } from "../message-sender";
import type {
  EveRouteHandler,
  EveSource,
  KithwireChannelConfig,
} from "../types";
import { AGENT_ID, CHANNEL_ID, makeClient, makeMsg } from "./helpers";

const SECRET = "loopback-secret-0123456789";
const SELF_URL = "http://eve.local:2000";

function setup(
  overrides: Pick<
    KithwireChannelConfig,
    "autoConnect" | "onError" | "sendRetry"
  > = {},
) {
  const kithwire = makeClient();
  const routes = new Map<string, EveRouteHandler>();
  const channel = kithwireChannel({
    POST: (path, handler) => {
      routes.set(path, handler);
      return { path };
    },
    gatewayUrl: "http://kithwire.local:3100",
    tokenProvider: async () => "jwt",
    agentUserId: AGENT_ID,
    selfUrl: SELF_URL,
    inboundSecret: SECRET,
    createClient: () => kithwire.client,
    ...overrides,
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
  const call = (
    path: string,
    body: unknown,
    secret: string | null = SECRET,
  ) => {
    const handler = routes.get(path);
    if (!handler) throw new Error(`no route ${path}`);
    return handler(
      new Request(`${SELF_URL}${path}`, {
        method: "POST",
        headers: secret ? { "x-kithwire-inbound-secret": secret } : {},
        body: JSON.stringify(body),
      }),
      { from },
    );
  };
  return { channel, kithwire, routes, from, sourceCalls, call };
}

const AUTH = {
  authenticator: "kithwire",
  principalType: "user",
  principalId: "alice",
  attributes: { channel_id: CHANNEL_ID },
};

afterEach(() => vi.unstubAllGlobals());

describe("kithwireChannel", () => {
  it("defaults turnPolicy to steer and declares the loopback routes", () => {
    const { channel, routes } = setup();
    expect(channel.turnPolicy).toBe("steer");
    expect([...routes.keys()]).toEqual([INBOUND_PATH, CONNECT_PATH]);
  });

  it("rejects a short inbound secret", () => {
    expect(() =>
      kithwireChannel({
        POST: () => ({}),
        gatewayUrl: "",
        tokenProvider: async () => "",
        agentUserId: AGENT_ID,
        selfUrl: SELF_URL,
        inboundSecret: "short",
      }),
    ).toThrow(/inboundSecret/);
  });

  it("connects to Kithwire as the Agent when the module loads", async () => {
    const { kithwire } = setup();
    await vi.waitFor(() =>
      expect(kithwire.of("connect")).toEqual([["connect", AGENT_ID]]),
    );
  });

  it("subscribes once, so a failed connect followed by a retry dispatches each message once", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const { kithwire, call } = setup({ autoConnect: false });
    kithwire.failNextConnects(2); // token provider outage, then the gateway down

    await expect(call(CONNECT_PATH, {})).rejects.toThrow(
      "token provider unavailable",
    );
    await expect(call(CONNECT_PATH, {})).rejects.toThrow(
      "token provider unavailable",
    );
    const res = await call(CONNECT_PATH, {});
    expect(res.status).toBe(200);
    expect(kithwire.of("connect")).toHaveLength(3);

    // Forwarding reaches fetch synchronously, so every listener set has
    // dispatched by the time emitMessage returns.
    kithwire.emitMessage(makeMsg({ content: "once please" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    kithwire.emitCardActioned({
      channelId: CHANNEL_ID,
      messageId: 1,
      action: "x",
      data: {},
      userId: "alice",
      at: "2026-09-18T00:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1); // no pending card, no dispatch
  });

  it("dispose unsubscribes and disconnects", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const { channel, kithwire } = setup();
    await vi.waitFor(() => expect(kithwire.of("connect")).toHaveLength(1));
    await channel.dispose();
    expect(kithwire.of("disconnect")).toHaveLength(1);
    kithwire.emitMessage(makeMsg());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("connects once, on demand, when autoConnect is off", async () => {
    const { kithwire, call } = setup({ autoConnect: false });
    expect(kithwire.of("connect")).toEqual([]);
    await call(CONNECT_PATH, {});
    const res = await call(CONNECT_PATH, {});
    expect(await res.json()).toEqual({ connected: true });
    expect(kithwire.of("connect")).toHaveLength(1);
  });

  it("answers 401 without the shared secret and never touches a session", async () => {
    const { call, from } = setup();
    const body = {
      op: "send",
      channel_id: CHANNEL_ID,
      message: "hi",
      auth: null,
    };
    expect((await call(INBOUND_PATH, body, null)).status).toBe(401);
    expect(
      (await call(INBOUND_PATH, body, "wrong-secret-0123456789abc")).status,
    ).toBe(401);
    expect((await call(CONNECT_PATH, {}, null)).status).toBe(401);
    expect(from).not.toHaveBeenCalled();
  });

  it("the inbound route sends to the session addressed by channel_id, reviving file URLs", async () => {
    const { call, sourceCalls } = setup();
    const res = await call(INBOUND_PATH, {
      op: "send",
      channel_id: CHANNEL_ID,
      message: [
        { type: "text", text: "see" },
        {
          type: "file",
          data: "https://rustfs.local/k",
          mediaType: "image/png",
        },
      ],
      auth: AUTH,
    });
    expect(res.status).toBe(202);
    expect(sourceCalls).toEqual([
      [
        "send",
        CHANNEL_ID,
        [
          { type: "text", text: "see" },
          {
            type: "file",
            data: new URL("https://rustfs.local/k"),
            mediaType: "image/png",
          },
        ],
        { auth: AUTH },
      ],
    ]);
  });

  it("answers 400 to a malformed inbound body and never touches a session", async () => {
    const { call, from } = setup();
    for (const body of [
      { op: "delete", channel_id: CHANNEL_ID, auth: AUTH },
      { op: "send", channel_id: CHANNEL_ID, message: "hi", auth: null },
      {
        op: "send",
        channel_id: CHANNEL_ID,
        message: [{ type: "x" }],
        auth: AUTH,
      },
      { op: "respond", channel_id: CHANNEL_ID, responses: "yes", auth: AUTH },
    ]) {
      expect((await call(INBOUND_PATH, body)).status).toBe(400);
    }
    expect(from).not.toHaveBeenCalled();
  });

  it("the inbound route delivers input responses with respond()", async () => {
    const { call, sourceCalls } = setup();
    const responses = [{ requestId: "req_A", optionId: "approve" }];
    await call(INBOUND_PATH, {
      op: "respond",
      channel_id: CHANNEL_ID,
      responses,
      auth: AUTH,
    });
    expect(sourceCalls).toEqual([
      ["respond", CHANNEL_ID, responses, { auth: AUTH }],
    ]);
  });

  it("loops a Kithwire message back through its own inbound route", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const { kithwire } = setup();
    await vi.waitFor(() => expect(kithwire.of("connect")).toHaveLength(1));

    kithwire.emitMessage(makeMsg({ content: "hello eve" }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      URL,
      RequestInit,
    ];
    expect(String(url)).toBe(`${SELF_URL}${INBOUND_PATH}`);
    expect(
      (init.headers as Record<string, string>)["x-kithwire-inbound-secret"],
    ).toBe(SECRET);
    expect(JSON.parse(init.body as string)).toMatchObject({
      op: "send",
      channel_id: CHANNEL_ID,
      message: "hello eve",
      auth: { principalId: "alice" },
    });
  });

  it("event handlers address Kithwire by the session's continuation token", async () => {
    const { channel, kithwire } = setup();
    const ctx = { continuation: { token: CHANNEL_ID } };
    await channel.events["turn.started"](undefined, ctx);
    await channel.events["message.appended"]({ messageDelta: "Hi" }, ctx);
    expect(kithwire.of("startTyping")).toEqual([["startTyping", CHANNEL_ID]]);
    expect(kithwire.of("streamMessage")[0]?.slice(3)).toEqual(["text", "Hi"]);
  });

  it("event handlers without an address do nothing", async () => {
    const { channel, kithwire } = setup();
    await channel.events["turn.started"](undefined, {});
    expect(kithwire.of("startTyping")).toEqual([]);
  });

  it("event handlers log Kithwire failures instead of failing the Eve turn", async () => {
    const { channel, kithwire } = setup();
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    kithwire.client.startTyping = () => {
      throw new Error("socket gone");
    };
    await expect(
      channel.events["turn.started"](undefined, {
        continuation: { token: CHANNEL_ID },
      }),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("reports to onError instead of the console when the product gives one", async () => {
    const reports: Array<[string, unknown]> = [];
    const { channel, kithwire } = setup({
      onError: (context, error) => reports.push([context, error]),
    });
    const gone = new Error("socket gone");
    kithwire.client.startTyping = () => {
      throw gone;
    };

    await channel.events["turn.started"](undefined, {
      continuation: { token: CHANNEL_ID },
    });

    expect(reports).toEqual([["delivering to Kithwire failed", gone]]);
  });

  it("tells onError which reply stayed undelivered, and completes the Eve event", async () => {
    const reports: Array<[string, unknown]> = [];
    const { channel, kithwire } = setup({
      onError: (context, error) => reports.push([context, error]),
      sendRetry: { deadlineMs: 0 },
    });
    const refused = new ProtocolError(
      ErrorCodes.RATE_LIMIT_EXCEEDED,
      "Rate limit exceeded",
    );
    kithwire.client.sendMessage = (_channelId, params) => ({
      localMessage: makeMsg({ content: params.content }),
      promise: Promise.reject(refused),
    });

    await expect(
      channel.events["message.completed"](
        { message: "Your order shipped.", finishReason: "stop" },
        { continuation: { token: CHANNEL_ID } },
      ),
    ).resolves.toBeUndefined();

    expect(reports).toHaveLength(1);
    expect(reports[0]?.[0]).toBe(
      `reply not delivered to channel ${CHANNEL_ID}`,
    );
    expect(reports[0]?.[1]).toBeInstanceOf(UndeliveredMessageError);
    expect(reports[0]?.[1]).toMatchObject({
      channelId: CHANNEL_ID,
      attempts: 1,
      cause: refused,
    });
  });

  it("fetchFile downloads presigned attachments and honours attachmentOrigins", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array([1, 2, 3]), {
            headers: { "content-type": "image/png" },
          }),
      ),
    );
    const open = setup().channel;
    const result = await open.fetchFile(
      "https://rustfs.local/kithwire/k?sig=1",
    );
    expect(result).toEqual({
      bytes: Buffer.from([1, 2, 3]),
      mediaType: "image/png",
    });

    const kithwire = makeClient();
    const restricted = kithwireChannel({
      POST: () => ({}),
      gatewayUrl: "",
      tokenProvider: async () => "",
      agentUserId: AGENT_ID,
      selfUrl: SELF_URL,
      inboundSecret: SECRET,
      attachmentOrigins: ["https://rustfs.local"],
      createClient: () => kithwire.client,
    });
    expect(await restricted.fetchFile("https://evil.example/x")).toBeNull();
    expect(
      await restricted.fetchFile("https://rustfs.local/ok"),
    ).not.toBeNull();
  });
});
