import { describe, expect, it } from "vitest";
import { createKithwireClient } from "../client/create-kithwire-client";
import { gatewayRoot } from "../client/gateway-url";
import { MemoryCacheAdapter } from "../storage/memory-cache-adapter";
import { flush, StubTransport } from "../testing";

describe("gatewayRoot", () => {
  it.each([
    ["https://chat.example.com", "https://chat.example.com"],
    ["https://chat.example.com/", "https://chat.example.com"],
    ["http://localhost:3100", "http://localhost:3100"],
    ["  HTTPS://chat.example.com//  ", "https://chat.example.com"],
    ["http://[::1]:3100", "http://[::1]:3100"],
  ])("accepts the gateway root %j", (url, root) => {
    expect(gatewayRoot(url)).toBe(root);
  });

  it.each([
    ["https://chat.example.com/chat/v1", 'has the path "/chat/v1"'],
    ["https://chat.example.com/ws", 'has the path "/ws"'],
    ["https://chat.example.com/kithwire/", 'has the path "/kithwire/"'],
    ["wss://chat.example.com", "uses wss://"],
    ["ws://localhost:3100/ws", "uses ws://"],
    ["https://chat.example.com?token=abc", "has a query or a fragment"],
    ["https://chat.example.com#top", "has a query or a fragment"],
    ["https://user:secret@chat.example.com", "must not carry credentials"],
    ["chat.example.com", "is not an absolute URL"],
    ["/api", "is not an absolute URL"],
    ["ftp://chat.example.com", "must start with http:// or https://"],
    ["https://", "has no host"],
    ["", "is missing"],
  ])("refuses %j and says why", (url, reason) => {
    expect(() => gatewayRoot(url)).toThrow(TypeError);
    expect(() => gatewayRoot(url)).toThrow(reason);
    expect(() => gatewayRoot(url)).toThrow("Pass the gateway root");
  });

  it("refuses a value that is not a string", () => {
    expect(() => gatewayRoot(undefined as unknown as string)).toThrow(
      "is missing",
    );
  });
});

/** Opens at once, and remembers where it was told to connect and as whom. */
class RecordingTransport extends StubTransport {
  readonly connected: Array<{ url: string; token: string }> = [];
  override connect(url?: string, token?: string) {
    this.connected.push({ url: String(url), token: String(token) });
    this.change("connected");
  }
}

describe("createKithwireClient", () => {
  const tokens = () => "token-for-u1";

  it("connects to the gateway root's socket with the host's token", async () => {
    const transport = new RecordingTransport();
    const client = createKithwireClient({
      url: "https://chat.example.com/",
      getToken: tokens,
      transport,
    });
    void client.connect("u1").catch(() => {});
    await flush();
    expect(transport.connected).toEqual([
      { url: "wss://chat.example.com/ws", token: "token-for-u1" },
    ]);
    client.disconnect();
  });

  it("accepts a token provider that answers later", async () => {
    const transport = new RecordingTransport();
    const client = createKithwireClient({
      url: "http://localhost:3100",
      getToken: async () => "later",
      transport,
    });
    void client.connect("u1").catch(() => {});
    await flush();
    expect(transport.connected.map((c) => c.token)).toEqual(["later"]);
    client.disconnect();
  });

  it("refuses a URL with a path before anything connects", () => {
    const transport = new StubTransport();
    expect(() =>
      createKithwireClient({
        url: "https://chat.example.com/chat/v1",
        getToken: tokens,
        transport,
      }),
    ).toThrow('has the path "/chat/v1"');
  });

  it("refuses to be created without a token provider", () => {
    expect(() =>
      createKithwireClient({
        url: "https://chat.example.com",
        getToken: undefined as unknown as () => string,
        transport: new StubTransport(),
      }),
    ).toThrow("needs getToken");
  });

  it("keeps unanswered sends in the storage it is given", async () => {
    const storage = new MemoryCacheAdapter();
    const client = createKithwireClient({
      url: "https://chat.example.com",
      getToken: tokens,
      transport: new StubTransport(true),
      storage,
    });
    void client.connect("u1").catch(() => {});
    await flush();
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hello",
      clientMsgId: "cccccccc-0000-4000-8000-000000000001",
    });
    pending.promise.catch(() => {});
    await flush();
    expect(
      storage
        .getAllKeys()
        .some((key) => key.includes("cccccccc-0000-4000-8000-000000000001")),
    ).toBe(true);
    client.disconnect();
  });
});
