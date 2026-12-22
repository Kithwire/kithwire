import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import type { MessageSendFrame } from "../protocol/frames";
import { sendKey } from "../queue/offline-queue";
import { queueKeyPrefix, storageScope } from "../storage/kithwire-keys";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const channelId = "11111111-1111-4111-8111-111111111111";
const now = Date.parse("2026-10-05T00:00:00Z");

function setup(initial: Record<string, string> = {}) {
  const transport = new StubTransport(true);
  const { storage, values } = memoryStorage(initial);
  const client = new ChatClientImpl(
    transport,
    "http://gw",
    async () => "token",
    storage,
    {},
    { now: () => now },
  );
  return { transport, client, values };
}

async function connectAs(
  client: ChatClientImpl,
  transport: StubTransport,
  userId: string,
) {
  const connecting = client.connect(userId);
  await vi.advanceTimersByTimeAsync(0);
  transport.emit({
    type: "connection.established",
    user_id: userId,
    connected_at: "2026-10-05T00:00:00Z",
  });
  await connecting;
}

const sends = (transport: StubTransport) =>
  transport.sent("message.send").map((frame) => frame.content);

const queued = (content: string): MessageSendFrame => ({
  type: "message.send",
  ref: "22222222-2222-4222-8222-222222222222",
  channel_id: channelId,
  msg_type: "text",
  content,
  client_msg_id: "33333333-3333-4333-8333-333333333333",
});
const DAY_MS = 24 * 60 * 60 * 1000;
const scopeOf = (userId: string) =>
  storageScope({ gatewayUrl: "http://gw", userId });
const queueKey = (userId: string, frame: MessageSendFrame) =>
  queueKeyPrefix(scopeOf(userId)) + sendKey(frame);

/** Storage as an earlier run of `userId`'s client left it at `at`. */
function leftBy(userId: string, frame: MessageSendFrame, at = now) {
  return {
    kithwire_meta: JSON.stringify({
      lastSyncTimestamp: at,
      scope: scopeOf(userId),
    }),
    [queueKey(userId, frame)]: JSON.stringify({
      frame,
      addedAt: at,
      expiresAt: at + DAY_MS,
      order: 0,
      owner: "an earlier run",
    }),
  };
}

afterEach(() => vi.useRealTimers());

describe("ending a session", () => {
  it("never sends a queued message whose send an explicit disconnect rejected", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    await connectAs(client, transport, "alice");
    transport.change("reconnecting");
    const pending = client.sendMessage(channelId, { content: "draft" });
    const rejected = expect(pending.promise).rejects.toThrow(
      "Connection closed before server acknowledged message",
    );
    await client.disconnect();
    await rejected;
    transport.frames = [];
    await connectAs(client, transport, "alice");
    expect(sends(transport)).toEqual([]);
  });

  it("sends nothing of the previous user's on the next user's connection", async () => {
    vi.useFakeTimers();
    const { transport, client, values } = setup();
    await connectAs(client, transport, "alice");
    transport.emit({
      type: "message.new",
      id: 41,
      channel_id: channelId,
      sender_id: "carol",
      msg_type: "text",
      content: "seen by alice",
      metadata: {},
      client_msg_id: "44444444-4444-4444-8444-444444444444",
      created_at: "2026-10-05T00:00:00Z",
    });
    values.set("kithwire_messages_alice", "cached for alice");
    transport.change("reconnecting");
    client
      .sendMessage(channelId, { content: "alice's note" })
      .promise.catch(() => {});
    transport.frames = [];
    await connectAs(client, transport, "bob");
    expect(sends(transport)).toEqual([]);
    expect(transport.sent("sync.request")).toEqual([]);
    expect(values.has("kithwire_messages_alice")).toBe(false);
  });

  it("never sends a queue persisted under another user, and leaves it for that user", async () => {
    vi.useFakeTimers();
    const note = queued("alice's offline note");
    const { transport, client, values } = setup({
      ...leftBy("alice", note),
      kithwire_messages_alice: "cached for alice",
    });
    await connectAs(client, transport, "bob");
    expect(sends(transport)).toEqual([]);
    expect(values.has("kithwire_messages_alice")).toBe(false);
    expect(values.has(queueKey("alice", note))).toBe(true);
  });

  it("discards a persisted send once it is older than the stale threshold", async () => {
    vi.useFakeTimers();
    const note = queued("yesterday's note");
    const { transport, client, values } = setup({
      ...leftBy("alice", note, now - 25 * 60 * 60 * 1000),
      kithwire_messages_alice: "cached yesterday",
    });
    await connectAs(client, transport, "alice");
    expect(sends(transport)).toEqual([]);
    expect(values.has(queueKey("alice", note))).toBe(false);
    expect(values.has("kithwire_messages_alice")).toBe(false);
  });

  it("still sends a queue persisted by the same user in a fresh session", async () => {
    vi.useFakeTimers();
    const { transport, client, values } = setup({
      ...leftBy("alice", queued("offline note")),
      kithwire_messages_alice: "cached for alice",
    });
    await connectAs(client, transport, "alice");
    expect(sends(transport)).toEqual(["offline note"]);
    expect(values.get("kithwire_messages_alice")).toBe("cached for alice");
  });

  it("keeps a persisted queue through a disconnect that came before it was signed in", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup(
      leftBy("alice", queued("offline note")),
    );
    const abandoned = client.connect("alice").catch(() => {});
    await client.disconnect();
    await abandoned;
    await connectAs(client, transport, "alice");
    expect(sends(transport)).toEqual(["offline note"]);
  });

  // The earlier run may be another tab that still waits to send it.
  it("leaves in storage what an earlier run of the previous user stored, when another user takes the client over", async () => {
    vi.useFakeTimers();
    const note = queued("alice's offline note");
    const { transport, client, values } = setup(leftBy("alice", note));
    const abandoned = client.connect("alice").catch(() => {});
    await connectAs(client, transport, "bob");
    await abandoned;
    expect(sends(transport)).toEqual([]);
    expect(values.has(queueKey("alice", note))).toBe(true);
  });

  it("removes from storage the sends it made itself, when another user takes the client over", async () => {
    vi.useFakeTimers();
    const { transport, client, values } = setup();
    await connectAs(client, transport, "alice");
    transport.change("reconnecting");
    client
      .sendMessage(channelId, { content: "alice's note" })
      .promise.catch(() => {});
    expect(
      [...values.keys()].filter((key) => key !== "kithwire_meta"),
    ).toHaveLength(1);
    await connectAs(client, transport, "bob");
    expect([...values.keys()]).toEqual(["kithwire_meta"]);
  });

  it("neither sends nor chokes on what an earlier version stored", async () => {
    vi.useFakeTimers();
    const { transport, client, values } = setup({
      kithwire_meta: JSON.stringify({
        lastSyncTimestamp: now,
        userId: "alice",
      }),
      kithwire_queue: JSON.stringify([
        { frame: queued("stored by 0.2.0"), addedAt: now },
      ]),
    });
    await connectAs(client, transport, "alice");
    expect(sends(transport)).toEqual([]);
    expect(values.has("kithwire_queue")).toBe(false);
  });

  it("replays this session's own sends made before the first connection", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    client
      .sendMessage(channelId, { content: "before connect" })
      .promise.catch(() => {});
    await connectAs(client, transport, "alice");
    expect(sends(transport)).toEqual(["before connect"]);
  });

  // Shrunk counterexample of chat-client.model.test.ts: session(bob),
  // connect(alice), send, session(alice) sent alice's message on bob's socket.
  it("sends nothing on the previous user's socket while the next user's token is pending", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    await connectAs(client, transport, "bob");
    transport.frames = [];
    const switching = client.connect("alice");
    client
      .sendMessage(channelId, { content: "alice's note" })
      .promise.catch(() => {});
    expect(transport.state).not.toBe("connected");
    expect(sends(transport)).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    transport.emit({
      type: "connection.established",
      user_id: "alice",
      connected_at: "2026-10-05T00:00:00Z",
    });
    await switching;
    expect(sends(transport)).toEqual(["alice's note"]);
  });
});
