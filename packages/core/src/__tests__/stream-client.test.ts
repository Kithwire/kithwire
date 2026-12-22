import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import type { ServerFrame } from "../protocol/frames";
import { StubTransport } from "./support/stub-transport";
import { memoryStorage } from "./support/memory-storage";

function setup() {
  const { storage, values } = memoryStorage();
  const transport = new StubTransport();
  const client = new ChatClientImpl(
    transport,
    "http://localhost",
    async () => "token",
    storage,
  );
  return { transport, client, storage, values };
}

describe("streamMessage / endStream", () => {
  it("sends a snake_case stream.update frame when connected", () => {
    const { transport, client } = setup();
    transport.change("connected");
    client.streamMessage("ch-1", "stream-1", "reasoning", "thinking…");
    expect(transport.frames).toEqual([
      {
        type: "stream.update",
        channel_id: "ch-1",
        stream_id: "stream-1",
        kind: "reasoning",
        text: "thinking…",
      },
    ]);
  });

  it("sends a snake_case stream.end frame when connected", () => {
    const { transport, client } = setup();
    transport.change("connected");
    client.endStream("ch-1", "stream-1", "failed");
    expect(transport.frames).toEqual([
      {
        type: "stream.end",
        channel_id: "ch-1",
        stream_id: "stream-1",
        status: "failed",
      },
    ]);
  });

  it("drops stream frames while disconnected and never queues them", () => {
    const { transport, client, values } = setup();
    client.streamMessage("ch-1", "stream-1", "text", "hello");
    client.endStream("ch-1", "stream-1", "cancelled");
    expect(transport.frames).toHaveLength(0);
    // Nothing persisted to the OfflineQueue's storage either.
    expect([...values.keys()].some((k) => k.includes("queue"))).toBe(false);
    // Reconnecting replays nothing: unlike message.send, streams are ephemeral.
    transport.change("connected");
    expect(transport.frames.filter((f) => f.type !== "sync.request")).toEqual(
      [],
    );
  });

  it("drops stream frames while reconnecting", () => {
    const { transport, client } = setup();
    transport.change("connected");
    transport.change("reconnecting");
    client.streamMessage("ch-1", "stream-1", "text", "hello");
    expect(transport.frames).toHaveLength(0);
  });
});

describe("stream events", () => {
  it("publishes camelCase StreamUpdate to onStreamUpdated subscribers", () => {
    const { transport, client } = setup();
    const handler = vi.fn();
    client.onStreamUpdated(handler);
    transport.emit({
      type: "stream.updated",
      channel_id: "ch-1",
      stream_id: "stream-1",
      kind: "activity",
      text: '[{"id":"a","label":"Searching","status":"running"}]',
      sender_id: "agent-1",
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      channelId: "ch-1",
      streamId: "stream-1",
      kind: "activity",
      text: '[{"id":"a","label":"Searching","status":"running"}]',
      senderId: "agent-1",
    });
    client.disconnect();
  });

  it("publishes camelCase StreamEnd to onStreamEnded subscribers", () => {
    const { transport, client } = setup();
    const handler = vi.fn();
    client.onStreamEnded(handler);
    transport.emit({
      type: "stream.ended",
      channel_id: "ch-1",
      stream_id: "stream-1",
      status: "cancelled",
      sender_id: "agent-1",
    });
    expect(handler).toHaveBeenCalledWith({
      channelId: "ch-1",
      streamId: "stream-1",
      status: "cancelled",
      senderId: "agent-1",
    });
  });

  it("stops delivering after unsubscribe and keeps events isolated", () => {
    const { transport, client } = setup();
    const updated = vi.fn();
    const ended = vi.fn();
    const unsubUpdated = client.onStreamUpdated(updated);
    client.onStreamEnded(ended);
    unsubUpdated();
    transport.emit({
      type: "stream.updated",
      channel_id: "ch-1",
      stream_id: "stream-1",
      kind: "text",
      text: "partial",
      sender_id: "agent-1",
    });
    expect(updated).not.toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();
    client.disconnect();
  });
});

afterEach(() => vi.useRealTimers());
describe("local stream idle cleanup", () => {
  const update: ServerFrame = {
    type: "stream.updated",
    channel_id: "ch-1",
    stream_id: "stream-1",
    sender_id: "agent-1",
    kind: "text",
    text: "partial",
  };
  it("expires a lost ending locally after60s without emitting a server ending or disconnecting", async () => {
    vi.useFakeTimers();
    const { client, transport } = setup();
    transport.change("connected");
    const expired = vi.fn();
    const ended = vi.fn();
    client.onStreamExpired(expired);
    client.onStreamEnded(ended);
    transport.emit(update);
    await vi.advanceTimersByTimeAsync(59999);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(expired).toHaveBeenCalledWith({
      channelId: "ch-1",
      streamId: "stream-1",
      senderId: "agent-1",
    });
    expect(ended).not.toHaveBeenCalled();
    expect(transport.state).toBe("connected");
    await client.disconnect();
  });
  it("resets idle cleanup for updates and keeps stream scopes independent", async () => {
    vi.useFakeTimers();
    const { client, transport } = setup();
    transport.change("connected");
    const expired = vi.fn();
    client.onStreamExpired(expired);
    transport.emit(update);
    transport.emit({ ...update, channel_id: "ch-2" });
    await vi.advanceTimersByTimeAsync(59000);
    transport.emit(update);
    await vi.advanceTimersByTimeAsync(1000);
    expect(expired).toHaveBeenCalledOnce();
    expect(expired.mock.calls[0]![0].channelId).toBe("ch-2");
    await vi.advanceTimersByTimeAsync(59000);
    expect(expired).toHaveBeenCalledTimes(2);
    await client.disconnect();
  });
  it.each(["ending", "final", "disconnect", "unauthorized"])(
    "cancels idle cleanup after %s",
    async (reason) => {
      vi.useFakeTimers();
      const { client, transport } = setup();
      transport.change("connected");
      const expired = vi.fn();
      client.onStreamExpired(expired);
      transport.emit(update);
      if (reason === "ending")
        transport.emit({
          type: "stream.ended",
          channel_id: "ch-1",
          stream_id: "stream-1",
          sender_id: "agent-1",
          status: "cancelled",
        });
      if (reason === "final")
        transport.emit({
          type: "message.new",
          channel_id: "ch-1",
          client_msg_id: "stream-1",
          sender_id: "agent-1",
          id: 10,
          msg_type: "text",
          content: "final",
          metadata: {},
          created_at: "2026-10-03T00:00:00Z",
        });
      if (reason === "disconnect") await client.disconnect();
      if (reason === "unauthorized") transport.change("unauthorized");
      await vi.advanceTimersByTimeAsync(60000);
      expect(expired).not.toHaveBeenCalled();
      await client.disconnect();
    },
  );
});
