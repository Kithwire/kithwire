import { describe, it, expect } from "vitest";
import { MessageCache } from "../cache/message-cache";
import { MemoryCacheAdapter } from "@kithwire/chat-core";
import { MMKVCacheAdapter } from "../cache/MMKVCacheAdapter";
import type { Message } from "@kithwire/chat-core";

function makeMsg(id: number, clientMsgId = `cmsg-${id}`): Message {
  return {
    id,
    channelId: "ch1",
    senderId: "u1",
    type: "text",
    content: `msg ${id}`,
    metadata: {},
    clientMsgId,
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
  };
}

describe("MessageCache", () => {
  it("stores and retrieves messages per channel", () => {
    const storage = new MemoryCacheAdapter();
    const cache = new MessageCache(storage);

    cache.set("ch1", [makeMsg(1), makeMsg(2)]);
    const msgs = cache.get("ch1");
    expect(msgs).toHaveLength(2);
    expect(msgs[0]!.id).toBe(1);
  });

  it("returns empty array for unknown channel", () => {
    const cache = new MessageCache(new MemoryCacheAdapter());
    expect(cache.get("unknown")).toEqual([]);
  });

  it("deduplicates on append by clientMsgId", () => {
    const cache = new MessageCache(new MemoryCacheAdapter());
    cache.set("ch1", [makeMsg(1, "cmsg-1")]);
    cache.append("ch1", makeMsg(2, "cmsg-1")); // dup clientMsgId
    expect(cache.get("ch1")).toHaveLength(1);
  });

  it("deduplicates on append by id", () => {
    const cache = new MessageCache(new MemoryCacheAdapter());
    cache.set("ch1", [makeMsg(1)]);
    cache.append("ch1", makeMsg(1, "different-cmsg"));
    expect(cache.get("ch1")).toHaveLength(1);
  });

  it("trims to 200 messages", () => {
    const cache = new MessageCache(new MemoryCacheAdapter());
    const msgs = Array.from({ length: 250 }, (_, i) => makeMsg(i));
    cache.set("ch1", msgs);
    expect(cache.get("ch1")).toHaveLength(200);
    expect(cache.get("ch1")[0]!.id).toBe(50); // kept last 200
  });

  it("clears all message keys", () => {
    const storage = new MemoryCacheAdapter();
    const cache = new MessageCache(storage);
    cache.set("ch1", [makeMsg(1)]);
    cache.set("ch2", [makeMsg(2)]);
    cache.clear();
    expect(cache.get("ch1")).toEqual([]);
    expect(cache.get("ch2")).toEqual([]);
  });
});

it("honors configured message and channel cache limits", () => {
  const storage = new MemoryCacheAdapter();
  const cache = new MessageCache(storage, {
    maxMessagesPerChannel: 2,
    maxChannels: 1,
  });
  cache.set("one", [makeMsg(1), makeMsg(2), makeMsg(3)]);
  expect(cache.get("one").map((m) => m.id)).toEqual([2, 3]);
  cache.set("two", [makeMsg(4)]);
  expect(cache.get("one")).toEqual([]);
});

describe("MessageCache across launches", () => {
  it("evicts channels cached by an earlier launch once over the limit", () => {
    const storage = new MemoryCacheAdapter();
    const earlier = new MessageCache(storage, { maxChannels: 2 });
    earlier.set("old-1", [makeMsg(1)]);
    earlier.set("old-2", [makeMsg(2)]);
    const relaunched = new MessageCache(storage, { maxChannels: 2 });
    relaunched.set("new", [makeMsg(3)]);
    const channels = storage
      .getAllKeys()
      .filter((key) => key.startsWith("kithwire_messages_"));
    expect(channels.sort()).toEqual([
      "kithwire_messages_new",
      "kithwire_messages_old-2",
    ]);
  });
});

describe("MessageCache with unreadable entries", () => {
  it.each([
    ["not JSON", "{"],
    ["JSON that is not an array", "{}"],
    ["an array of non-messages", "[1, 2]"],
    ["messages missing fields", '[{"id": 1}]'],
  ])("discards %s and reports it", (_name, raw) => {
    const storage = new MemoryCacheAdapter();
    storage.setItem("kithwire_messages_ch1", raw);
    const reported: string[] = [];
    const cache = new MessageCache(storage, {}, (channelId) =>
      reported.push(channelId),
    );
    expect(cache.get("ch1")).toEqual([]);
    expect(reported).toEqual(["ch1"]);
    expect(storage.getItem("kithwire_messages_ch1")).toBeNull();
    cache.append("ch1", makeMsg(1));
    expect(cache.get("ch1").map((m) => m.id)).toEqual([1]);
  });
});

describe("MMKVCacheAdapter", () => {
  it("refuses to run without an MMKV instance", () => {
    expect(() => new MMKVCacheAdapter({} as never)).toThrow(TypeError);
  });

  it("stores through the MMKV instance it was given", () => {
    const values = new Map<string, string>();
    const adapter = new MMKVCacheAdapter({
      getString: (key) => values.get(key),
      set: (key, value) => {
        values.set(key, value);
      },
      delete: (key) => {
        values.delete(key);
      },
      getAllKeys: () => [...values.keys()],
    });
    adapter.setItem("k", "v");
    expect(values.get("k")).toBe("v");
    expect(adapter.getItem("missing")).toBeNull();
  });
});

describe("MessageCache bounds", () => {
  it("ignores bounds a client configured on the same storage", async () => {
    const { ChatClientImpl, WebSocketTransport } = await import(
      "@kithwire/chat-core"
    );
    const storage = new MemoryCacheAdapter();
    const client = new ChatClientImpl(
      new WebSocketTransport(),
      "http://fixture.invalid",
      async () => "token",
      storage,
    );
    client.configure({ cache: { maxChannels: 1 } });
    const cache = new MessageCache(storage);
    cache.set("a", [makeMsg(1)]);
    cache.set("b", [makeMsg(2)]);
    expect(cache.get("a").map((m) => m.id)).toEqual([1]);
    expect(cache.get("b").map((m) => m.id)).toEqual([2]);
  });
});
