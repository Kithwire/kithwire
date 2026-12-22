import { describe, expect, it } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import {
  ProtocolError,
  SendExpiredError,
  StoredSendsDiscardedError,
} from "../client/errors";
import { sendKey } from "../queue/offline-queue";
import { queueKeyPrefix, storageScope } from "../storage/kithwire-keys";
import { flush } from "../testing";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const channelId = "11111111-1111-4111-8111-111111111111";

function setup() {
  const clock = { now: 1_000_000 };
  const transport = new StubTransport();
  const client = new ChatClientImpl(
    transport,
    "http://gw",
    async () => "token",
    memoryStorage().storage,
    { cache: { staleThresholdMs: 60_000 } },
    { now: () => clock.now },
  );
  return { transport, client, clock };
}

describe("sends made while not connected", () => {
  it("sends the newest read position per channel once connected", () => {
    const { transport, client } = setup();
    client.markAsRead(channelId, 10);
    client.markAsRead(channelId, 12);
    client.markAsRead(channelId, 11);
    transport.frames = [];
    transport.change("connected");
    expect(transport.sent("read.update")).toEqual([
      { type: "read.update", channel_id: channelId, last_read_msg_id: 12 },
    ]);
  });

  it("sends a read position at once while connected and does not repeat it", () => {
    const { transport, client } = setup();
    transport.change("connected");
    client.markAsRead(channelId, 5);
    transport.change("reconnecting");
    transport.change("connected");
    expect(transport.sent("read.update")).toHaveLength(1);
  });

  it("rejects a queued message older than the stale threshold instead of sending it", async () => {
    const { transport, client, clock } = setup();
    const pending = client.sendMessage(channelId, { content: "last week" });
    clock.now += 60_001;
    transport.change("connected");
    await expect(pending.promise).rejects.toBeInstanceOf(SendExpiredError);
    expect(transport.sent("message.send")).toEqual([]);
  });

  it.each([
    ["content beyond the limit", { content: "x".repeat(5001) }],
    [
      "the reserved metadata key",
      { content: "hi", metadata: { _actions: [] } },
    ],
    [
      "metadata beyond its cap",
      { content: "hi", metadata: { blob: "x".repeat(70_000) } },
    ],
    ["empty text", { content: "" }],
    ["a file type", { content: "photo", type: "file" as const }],
    [
      "a custom type of 65 characters",
      { content: "hi", type: "custom" as const, customType: "a".repeat(65) },
    ],
    [
      "metadata JSON cannot carry",
      { content: "hi", metadata: { duration: 3n } },
    ],
    ["a channel id that is not a UUID", { content: "hi" }, "channel-1"],
    [
      "metadata whose JSON is a list",
      { content: "hi", metadata: { toJSON: () => [1] } },
    ],
  ])(
    "refuses a send with %s without storing or sending it",
    async (_, params, channel = channelId) => {
      const { storage, values } = memoryStorage();
      const transport = new StubTransport();
      const client = new ChatClientImpl(
        transport,
        "http://gw",
        async () => "token",
        storage,
        {},
      );
      transport.change("connected");
      const pending = client.sendMessage(channel, params);
      expect(pending.localMessage.sendingStatus).toBe("failed");
      await expect(pending.promise).rejects.toMatchObject({
        constructor: ProtocolError,
        code: 4000,
      });
      expect(transport.sent("message.send")).toEqual([]);
      expect([...values.keys()]).toEqual([]);
    },
  );
});

describe("a send as JSON carries it", () => {
  it("is judged, stored and sent as that JSON", () => {
    const { storage, values } = memoryStorage();
    const transport = new StubTransport();
    const client = new ChatClientImpl(
      transport,
      "http://gw",
      async () => "token",
      storage,
      {},
    );
    transport.change("connected");
    const pending = client.sendMessage(channelId, {
      content: "hi",
      metadata: { _actions: undefined, at: new Date(0) },
    });
    pending.promise.catch(() => undefined);
    expect(pending.localMessage.sendingStatus).toBe("pending");
    const [sent] = transport.sent("message.send");
    expect(sent?.["metadata"]).toEqual({ at: "1970-01-01T00:00:00.000Z" });
    expect(Object.hasOwn(sent?.["metadata"] as object, "_actions")).toBe(false);
    void values;
    client.disconnect();
  });
});

describe("stored sends the client discards", () => {
  it("are reported to onProtocolError and never as a failure of the host", async () => {
    const scope = storageScope({ gatewayUrl: "http://gw", userId: "alice" });
    const frame = {
      type: "message.send",
      ref: "ref-1",
      channel_id: channelId,
      msg_type: "text",
      content: "x".repeat(5001),
      client_msg_id: "cmsg-1",
    } as const;
    const { storage } = memoryStorage({
      [queueKeyPrefix(scope) + sendKey(frame)]: JSON.stringify({
        frame,
        addedAt: 1,
        expiresAt: 9e15,
        order: 0,
        owner: "a run",
      }),
    });
    const failures: unknown[] = [];
    const transport = new StubTransport(true);
    const client = new ChatClientImpl(
      transport,
      "http://gw",
      async () => "token",
      storage,
      {},
      { reportError: (error) => failures.push(error) },
    );
    const reported: unknown[] = [];
    client.onProtocolError((error) => reported.push(error));
    void client.connect("alice").catch(() => undefined);
    await flush();
    expect(reported).toHaveLength(1);
    expect(reported[0]).toBeInstanceOf(StoredSendsDiscardedError);
    expect(failures).toEqual([]);
    client.disconnect();
  });

  it("keep a send made while they are reported, and send it on connecting", async () => {
    const scope = storageScope({ gatewayUrl: "http://gw", userId: "alice" });
    const { storage } = memoryStorage({
      [queueKeyPrefix(scope) +
        sendKey({ channel_id: channelId, client_msg_id: "unreadable" })]: "{}",
    });
    const transport = new StubTransport(true);
    const client = new ChatClientImpl(
      transport,
      "http://gw",
      async () => "token",
      storage,
      {},
    );
    client.onProtocolError(() => {
      void client
        .sendMessage(channelId, { content: "replacement" })
        .promise.catch(() => undefined);
    });
    void client.connect("alice").catch(() => undefined);
    await flush();
    expect(client.connectionState).toBe("connected");
    expect(
      transport.sent("message.send").map((frame) => frame["content"]),
    ).toEqual(["replacement"]);
    client.disconnect();
  });
});
