import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { WebSocketTransport } from "../transport/websocket-transport";
import { HttpClient } from "../client/http";
import { AuthError } from "../client/auth-error";
import { ChatClientImpl } from "../client/chat-client-impl";
import { FakeSockets } from "./support/fake-sockets";
import { memoryStorage } from "./support/memory-storage";
import { FetchStub } from "./support/fetch-stub";
let sockets = new FakeSockets();
let network = new FetchStub();
beforeEach(() => {
  sockets = new FakeSockets();
  network = new FetchStub();
});
afterEach(() => {
  vi.useRealTimers();
});
describe("bounded authentication refresh", () => {
  it("does not retry or reject client authentication when a cancelled provider later denies", async () => {
    let rejectProvider!: (error: Error) => void;
    const provider = vi.fn(
      () =>
        new Promise<string>((_, reject) => {
          rejectProvider = reject;
        }),
    );
    const fetcher = vi.fn();
    network.use(fetcher);
    const unauthorized = vi.fn();
    const controller = new AbortController();
    const http = new HttpClient("http://gw", provider, {
      fetch: network.fetch,
      onUnauthorized: unauthorized,
    });
    const request = http.getMessages("id", { limit: 100 }, controller.signal);
    const cancelled = expect(request).rejects.toThrow("Request cancelled");
    controller.abort();
    rejectProvider(new AuthError());
    await cancelled;
    expect(provider).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("does not let an obsolete HTTP401 trigger refresh or auth cleanup in a new connection", async () => {
    let generation = 0;
    let respond!: (response: Response) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    );
    network.use(fetcher);
    const provider = vi.fn(async () => "fake-noncredential");
    const unauthorized = vi.fn();
    const http = new HttpClient("http://gw", provider, {
      fetch: network.fetch,
      onUnauthorized: unauthorized,
      requestGeneration: () => generation,
    });
    const request = http.getChannel("id");
    const cancelled = expect(request).rejects.toThrow("Request superseded");
    await Promise.resolve();
    await Promise.resolve();
    ++generation;
    respond(new Response("{}", { status: 401 }));
    await cancelled;
    expect(provider).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("retains the original generation through a pending authentication refresh", async () => {
    vi.useFakeTimers();
    let generation = 0;
    let rejectRefresh!: (error: Error) => void;
    const provider = vi
      .fn()
      .mockResolvedValueOnce("fake-noncredential")
      .mockImplementationOnce(
        () =>
          new Promise<string>((_, reject) => {
            rejectRefresh = reject;
          }),
      );
    network.use(vi.fn(async () => new Response("{}", { status: 401 })));
    const unauthorized = vi.fn();
    const http = new HttpClient("http://gw", provider, {
      fetch: network.fetch,
      onUnauthorized: unauthorized,
      requestGeneration: () => generation,
    });
    const request = http.getChannel("id");
    const cancelled = expect(request).rejects.toThrow("Request superseded");
    await vi.advanceTimersByTimeAsync(0);
    expect(provider).toHaveBeenCalledTimes(2);
    ++generation;
    rejectRefresh(new AuthError());
    await cancelled;
    expect(unauthorized).not.toHaveBeenCalled();
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("preserves an HTTP-prefixed transient provider error after a gateway rejection", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 401 }));
    network.use(fetcher);
    const unavailable = new Error("HTTP 503: login backend unavailable");
    const provider = vi
      .fn()
      .mockResolvedValueOnce("revoked")
      .mockRejectedValue(unavailable);
    const failed = vi.fn();
    const http = new HttpClient("http://gw", provider, {
      fetch: network.fetch,
      onUnauthorized: failed,
    });
    await expect(http.getChannel("id")).rejects.toBe(unavailable);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
  });
  it.each([
    new TypeError("Network unavailable"),
    new DOMException("Cancelled", "AbortError"),
  ])(
    "preserves a transient provider failure on an initial REST request: %s",
    async (failure) => {
      const fetcher = vi.fn();
      network.use(fetcher);
      const provider = vi.fn().mockRejectedValue(failure);
      const unauthorized = vi.fn();
      const http = new HttpClient("http://gw", provider, {
        fetch: network.fetch,
        onUnauthorized: unauthorized,
      });
      await expect(http.getChannel("id")).rejects.toBe(failure);
      expect(provider).toHaveBeenCalledTimes(1);
      expect(fetcher).not.toHaveBeenCalled();
      expect(unauthorized).not.toHaveBeenCalled();
    },
  );
  it.each(["network", "json"])(
    "preserves a %s failure in the HTTP refresh retry",
    async (kind) => {
      const failure =
        kind === "network"
          ? new TypeError("Network unavailable")
          : new SyntaxError("Invalid JSON");
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response("{}", { status: 401 }));
      if (kind === "network") fetcher.mockRejectedValueOnce(failure);
      else
        fetcher.mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => {
            throw failure;
          },
        });
      network.use(fetcher);
      const provider = vi.fn(async () => "token");
      const unauthorized = vi.fn();
      const http = new HttpClient("http://gw", provider, {
        fetch: network.fetch,
        onUnauthorized: unauthorized,
      });
      await expect(http.getChannel("id")).rejects.toBe(failure);
      expect(provider).toHaveBeenCalledTimes(2);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(unauthorized).not.toHaveBeenCalled();
    },
  );
  it("preserves a transient provider failure on initial connect", async () => {
    const unavailable = new TypeError("Provider unavailable");
    const provider = vi.fn().mockRejectedValueOnce(unavailable);
    const client = new ChatClientImpl(
      new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
      "http://gw",
      provider,
      memoryStorage().storage,
      {},
      { fetch: network.fetch },
    );
    const unauthorized = vi.fn();
    client.onAuthError(unauthorized);
    await expect(client.connect("alice")).rejects.toBe(unavailable);
    expect(client.connectionState).toBe("disconnected");
    expect(unauthorized).not.toHaveBeenCalled();
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it("lets a REST request made while connect awaits its token share that token", async () => {
    let release!: (token: string) => void;
    const provider = vi.fn().mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: "id", type: "group" }), {
          status: 200,
        }),
    );
    network.use(fetcher);
    const client = new ChatClientImpl(
      new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
      "http://gw",
      provider,
      memoryStorage().storage,
      {},
      { fetch: network.fetch },
    );
    const connecting = client.connect("alice");
    const channel = client.getChannel("id");
    await Promise.resolve();
    expect(fetcher).not.toHaveBeenCalled();
    release("shared");
    await expect(channel).resolves.toMatchObject({ id: "id" });
    expect(fetcher.mock.calls[0]).toEqual([
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer shared" }),
      }),
    ]);
    expect(sockets.latest().protocols).toContain("kithwire-token.shared");
    expect(provider).toHaveBeenCalledOnce();
    sockets.latest().establish();
    await connecting;
    await client.disconnect();
  });

  it("asks the provider again only to replace a refused token, and for the next identity", async () => {
    let issued = 0;
    const provider = vi.fn(async () => `token-${++issued}`);
    const seen: string[] = [];
    network.use(async (_input, init) => {
      const auth = String(
        (init?.headers as Record<string, string>)["Authorization"],
      );
      seen.push(auth);
      return auth === "Bearer token-1"
        ? new Response("{}", { status: 401 })
        : new Response(JSON.stringify({ id: "id", type: "group" }), {
            status: 200,
          });
    });
    const client = new ChatClientImpl(
      new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
      "http://gw",
      provider,
      memoryStorage().storage,
      {},
      { fetch: network.fetch },
    );
    const connecting = client.connect("alice");
    await vi.waitFor(() => expect(sockets.all).toHaveLength(1));
    sockets.latest().establish();
    await connecting;
    await Promise.all([client.getChannel("id"), client.getChannel("id")]);
    await client.getChannel("id");
    expect(provider).toHaveBeenCalledTimes(2);
    expect(seen.filter((auth) => auth === "Bearer token-2")).toHaveLength(3);

    const bob = client.connect("bob");
    await vi.waitFor(() => expect(sockets.all).toHaveLength(2));
    expect(sockets.latest().protocols).toContain("kithwire-token.token-3");
    sockets.latest().establish("bob");
    await bob;
    await client.disconnect();
  });

  it("treats typed provider denial on initial connect as terminal without asking again", async () => {
    const provider = vi.fn().mockRejectedValue(new AuthError());
    const client = new ChatClientImpl(
      new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
      "http://gw",
      provider,
      memoryStorage().storage,
      {},
      { fetch: network.fetch },
    );
    await expect(client.connect("alice")).rejects.toBeInstanceOf(AuthError);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(client.connectionState).toBe("unauthorized");
    expect(sockets.all).toHaveLength(0);
  });
  it("treats typed provider rejection before REST as terminal without asking again or sending a request", async () => {
    const fetcher = vi.fn();
    network.use(fetcher);
    const provider = vi.fn().mockRejectedValue(new AuthError());
    const failed = vi.fn();
    const http = new HttpClient("http://gw", provider, {
      fetch: network.fetch,
      onUnauthorized: failed,
    });
    await expect(http.getChannel("id")).rejects.toBeInstanceOf(AuthError);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("refreshes once after 4001, then enters terminal unauthorized without a timer", async () => {
    const provider = vi.fn(async () => "fresh");
    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      random: () => 1,
    });
    transport.connect("ws://gw/ws", "old", provider);
    sockets.at(0).reject();
    await Promise.resolve();
    expect(provider).toHaveBeenCalledTimes(1);
    expect(sockets.at(1).protocols).toEqual([
      "kithwire",
      "kithwire-token.fresh",
    ]);
    sockets.at(1).reject();
    await Promise.resolve();
    expect(transport.state).toBe("unauthorized");
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it("stops when the provider explicitly rejects a WebSocket refresh", async () => {
    vi.useFakeTimers();
    const provider = vi.fn().mockRejectedValue(new AuthError());
    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      random: () => 1,
    });
    transport.connect("ws://gw/ws", "revoked", provider);
    sockets.at(0).reject();
    await vi.advanceTimersByTimeAsync(30000);
    expect(transport.state).toBe("unauthorized");
    expect(provider).toHaveBeenCalledTimes(1);
    expect(sockets.all).toHaveLength(1);
    transport.disconnect();
  });
  it("backs off repeated provider outages after a rejected session without reconnecting the old token", async () => {
    vi.useFakeTimers();
    const provider = vi
      .fn()
      .mockRejectedValue(new TypeError("Provider offline"));
    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      random: () => 1,
    });
    transport.connect("ws://gw/ws", "revoked", provider);
    sockets.at(0).reject();
    await vi.advanceTimersByTimeAsync(0);
    expect(provider).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(provider).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(provider).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(provider).toHaveBeenCalledTimes(3);
    expect(transport.state).toBe("reconnecting");
    expect(sockets.all).toHaveLength(1);
    transport.disconnect();
    await vi.advanceTimersByTimeAsync(30000);
    expect(provider).toHaveBeenCalledTimes(3);
  });
  it("treats explicit provider rejection of a REST refresh as terminal without a second request", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }));
    network.use(fetcher);
    const rejection = new AuthError();
    const provider = vi
      .fn()
      .mockResolvedValueOnce("revoked")
      .mockRejectedValueOnce(rejection);
    const unauthorized = vi.fn();
    const http = new HttpClient("http://gw", provider, {
      fetch: network.fetch,
      onUnauthorized: unauthorized,
    });
    await expect(http.getChannel("id")).rejects.toBe(rejection);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(unauthorized).toHaveBeenCalledExactlyOnceWith(rejection);
  });
  it("resets the rejection streak only after an established session", async () => {
    const provider = vi.fn(async () => "fresh");
    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      random: () => 1,
    });
    transport.connect("ws://gw/ws", "old", provider);
    sockets.at(0).reject();
    await Promise.resolve();
    sockets.at(1).established();
    sockets.at(1).reject();
    await Promise.resolve();
    expect(provider).toHaveBeenCalledTimes(2);
    transport.disconnect();
  });
  it("retries a REST 401 once and emits a typed terminal error", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 401 }));
    network.use(fetcher);
    const provider = vi.fn(async () => "token"),
      failed = vi.fn();
    const http = new HttpClient("http://gw", provider, {
      fetch: network.fetch,
      onUnauthorized: failed,
    });
    await expect(http.getChannel("id")).rejects.toBeInstanceOf(AuthError);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledTimes(1);
  });
  it("handles empty DELETE responses and propagates forbidden", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response("denied", { status: 403 }));
    network.use(fetcher);
    const http = new HttpClient("http://gw", async () => "token", {
      fetch: network.fetch,
    });
    await expect(http.deleteMessage("id", 1)).resolves.toBeUndefined();
    await expect(http.removeParticipant("id", "alice")).rejects.toThrow(
      "HTTP 403",
    );
  });
});

describe("terminal session cleanup", () => {
  it("keeps cached messages and pending offline sends when a REST refresh cannot reach the provider", async () => {
    const failure = new TypeError("Provider offline");
    network.use(vi.fn().mockResolvedValue(new Response("{}", { status: 401 })));
    const provider = vi
      .fn()
      .mockResolvedValueOnce("old")
      .mockRejectedValueOnce(failure);
    const { storage, values } = memoryStorage();
    const client = new ChatClientImpl(
      new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
      "http://gw",
      provider,
      storage,
      {},
      { fetch: network.fetch },
    );
    values.set("kithwire_messages_secret", "cached");
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "queued",
    });
    let settled = false;
    pending.promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await expect(client.getChannel("id")).rejects.toBe(failure);
    expect(client.connectionState).toBe("disconnected");
    expect(values.get("kithwire_messages_secret")).toBe("cached");
    expect(settled).toBe(false);
    await client.disconnect();
  });
  it("backs off a transient WebSocket refresh without replaying the rejected token or dropping queued sends", async () => {
    vi.useFakeTimers();
    const { storage, values } = memoryStorage();
    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      random: () => 1,
    });
    const client = new ChatClientImpl(
      transport,
      "http://gw",
      async () => "unused",
      storage,
      {},
      { fetch: network.fetch },
    );
    const provider = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Provider offline"))
      .mockResolvedValue("fresh");
    values.set("kithwire_messages_secret", "cached");
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "queued",
    });
    let settled = false;
    pending.promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    transport.connect("ws://gw/ws", "revoked", provider);
    sockets.at(0).reject();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.connectionState).toBe("reconnecting");
    expect(values.get("kithwire_messages_secret")).toBe("cached");
    expect(settled).toBe(false);
    expect(sockets.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(sockets.at(1).protocols).toEqual([
      "kithwire",
      "kithwire-token.fresh",
    ]);
    // The provider recovered, but this token is still rejected: only one new token may reach the gateway.
    sockets.at(1).reject();
    await vi.advanceTimersByTimeAsync(30000);
    expect(client.connectionState).toBe("unauthorized");
    expect(provider).toHaveBeenCalledTimes(2);
    expect(sockets.all).toHaveLength(2);
    expect(settled).toBe(true);
    await client.disconnect();
  });
  it("rejects pending and future sends, clears Kithwire persistence and never replays them", async () => {
    const { storage, values } = memoryStorage();

    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      random: () => 1,
    });
    const client = new ChatClientImpl(
      transport,
      "http://gw",
      async () => "token",
      storage,
      {},
      { fetch: network.fetch },
    );
    values.set("kithwire_messages_secret", "cached");
    values.set("product_preference", "preserve");
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "queued",
    });
    const rejected = expect(pending.promise).rejects.toBeInstanceOf(AuthError);
    transport.connect("ws://gw/ws", "old", async () => "fresh");
    sockets.at(0).reject();
    await Promise.resolve();
    sockets.at(1).reject();
    await rejected;
    expect(values.has("kithwire_messages_secret")).toBe(false);
    expect(values.get("product_preference")).toBe("preserve");
    const future = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "blocked",
    });
    expect(future.localMessage.sendingStatus).toBe("failed");
    await expect(future.promise).rejects.toBeInstanceOf(AuthError);
    transport.connect("ws://gw/ws", "fresh", async () => "fresh");
    sockets.at(2).established();
    expect(
      sockets.at(2).frames.filter((f) => f.type === "message.send"),
    ).toEqual([]);
    await client.disconnect();
  });
});
