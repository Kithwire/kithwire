import { afterEach, describe, expect, it, vi } from "vitest";
import { MMKVCacheAdapter, type MMKVLike } from "../cache/MMKVCacheAdapter";
import { createKithwireClient } from "../client/create-kithwire-client";

afterEach(() => vi.unstubAllGlobals());

/** Records the sockets the client opens, and opens each at once. */
function openSockets() {
  const opened: Array<{ url: string; protocols: unknown }> = [];
  class OpenSocket {
    static readonly OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string, protocols?: unknown) {
      opened.push({ url, protocols });
    }
    addEventListener() {}
    removeEventListener() {}
    send() {}
    close() {}
  }
  vi.stubGlobal("WebSocket", OpenSocket);
  return opened;
}

function memoryMmkv(): MMKVLike & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getString: (key) => values.get(key),
    set: (key, value) => void values.set(key, value),
    delete: (key) => void values.delete(key),
    getAllKeys: () => [...values.keys()],
  };
}

describe("createKithwireClient (React Native)", () => {
  it("opens no socket until it is asked to connect, then the gateway root's", async () => {
    const opened = openSockets();
    const client = createKithwireClient({
      url: "https://chat.example.com",
      getToken: async () => "session-token",
    });
    expect(opened).toEqual([]);
    client.connect("u1").catch(() => {});
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toEqual({
      url: "wss://chat.example.com/ws",
      protocols: ["kithwire", "kithwire-token.session-token"],
    });
    await client.disconnect();
  });

  it("keeps unanswered sends in MMKV when given the adapter", async () => {
    openSockets();
    const mmkv = memoryMmkv();
    const client = createKithwireClient({
      url: "https://chat.example.com",
      getToken: () => "session-token",
      storage: new MMKVCacheAdapter(mmkv),
    });
    client.connect("u1").catch(() => {});
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hello",
      clientMsgId: "cccccccc-0000-4000-8000-000000000001",
    });
    pending.promise.catch(() => {});
    await vi.waitFor(() =>
      expect(
        [...mmkv.values.keys()].some((key) =>
          key.includes("cccccccc-0000-4000-8000-000000000001"),
        ),
      ).toBe(true),
    );
    await client.disconnect();
  });

  it("refuses a URL that is not the gateway root", () => {
    expect(() =>
      createKithwireClient({
        url: "wss://chat.example.com/ws",
        getToken: () => "t",
      }),
    ).toThrow("uses wss://");
  });
});
