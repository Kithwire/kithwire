import { describe, expect, it } from "vitest";
import { createChannelMessages } from "../collection/channel-messages";
import { isEdited } from "../collection/edited";
import type { StreamUpdate } from "../types/stream";
import { createHeldClient, flush, makeMessage } from "../testing";

const AT = "2026-10-03T00:00:05.000Z";

function open(channelId = "ch1", fake = createHeldClient()) {
  const messages = createChannelMessages(fake.client, channelId, () => AT);
  const stop = messages.subscribe(() => {});
  return { ...fake, messages, stop, snapshot: () => messages.getSnapshot() };
}

const agentStream: StreamUpdate = {
  channelId: "ch1",
  streamId: "s1",
  senderId: "agent",
  kind: "text",
  text: "working",
};

describe("createChannelMessages history", () => {
  it("is loading until the latest page lands, then ready with hasMore", async () => {
    const c = open();
    expect(c.snapshot()).toMatchObject({
      status: "loading",
      messages: [],
      hasMore: false,
    });
    c.pages[0]!.resolve({
      messages: [makeMessage(1), makeMessage(2)],
      hasMore: true,
    });
    await flush();
    expect(c.snapshot()).toMatchObject({
      status: "ready",
      error: null,
      hasMore: true,
    });
    expect(c.snapshot().messages.map((m) => m.id)).toEqual([1, 2]);
  });

  it("reports a failed first page as an error, not an empty channel, and recovers on reload", async () => {
    const c = open();
    const failure = new Error("403 Forbidden");
    c.pages[0]!.reject(failure);
    await flush();
    expect(c.snapshot()).toMatchObject({
      status: "error",
      error: failure,
      messages: [],
    });
    c.messages.reload();
    expect(c.snapshot().status).toBe("loading");
    c.pages[1]!.resolve({ messages: [makeMessage(1)], hasMore: false });
    await flush();
    expect(c.snapshot()).toMatchObject({ status: "ready", error: null });
  });

  it("applies the first page even when the socket connects while it is in flight", async () => {
    const c = open();
    c.client.emit("connectionState", "connecting");
    c.client.emit("connectionState", "connected");
    c.pages[0]!.resolve({ messages: [makeMessage(1)], hasMore: false });
    await flush();
    expect(c.snapshot()).toMatchObject({ status: "ready" });
    expect(c.snapshot().messages.map((m) => m.id)).toEqual([1]);
  });

  it("keeps sends and live messages that happened while the first page was in flight", async () => {
    const c = open();
    c.messages.send({ content: "early" });
    c.client.emit("message", makeMessage(3));
    c.pages[0]!.resolve({
      messages: [makeMessage(1), makeMessage(2)],
      hasMore: false,
    });
    await flush();
    expect(c.snapshot().messages.map((m) => [m.id, m.content])).toEqual([
      [1, "message 1"],
      [2, "message 2"],
      [3, "message 3"],
      [0, "early"],
    ]);
  });

  it("keeps channels apart: another channel's events and history never mix in", async () => {
    const fake = createHeldClient();
    const one = open("ch1", fake);
    const two = open("ch2", fake);
    fake.pages[0]!.resolve({ messages: [makeMessage(10)], hasMore: true });
    fake.pages[1]!.resolve({
      messages: [makeMessage(20, { channelId: "ch2" })],
      hasMore: true,
    });
    await flush();
    fake.client.emit("message", makeMessage(21, { channelId: "ch2" }));
    expect(one.snapshot().messages.map((m) => m.id)).toEqual([10]);
    expect(two.snapshot().messages.map((m) => m.id)).toEqual([20, 21]);
    void one.messages.loadMore();
    void two.messages.loadMore();
    expect(fake.pages.slice(2).map((page) => page.params)).toEqual([
      { before: 10, limit: 50 },
      { before: 20, limit: 50 },
    ]);
  });
});

describe("createChannelMessages loadMore", () => {
  async function ready(hasMore = true) {
    const c = open();
    c.pages[0]!.resolve({ messages: [makeMessage(100)], hasMore });
    await flush();
    return c;
  }

  it("shares one request between overlapping calls and exposes loadingMore", async () => {
    const c = await ready();
    const first = c.messages.loadMore();
    const second = c.messages.loadMore();
    expect(second).toBe(first);
    expect(c.pages).toHaveLength(2);
    expect(c.snapshot().loadingMore).toBe(true);
    c.pages[1]!.resolve({ messages: [makeMessage(99)], hasMore: false });
    await first;
    expect(c.snapshot()).toMatchObject({ loadingMore: false, hasMore: false });
    expect(c.snapshot().messages.map((m) => m.id)).toEqual([99, 100]);
    await c.messages.loadMore();
    expect(c.pages).toHaveLength(2);
  });

  it("resolves on failure and reports it through error", async () => {
    const c = await ready();
    const failure = new Error("offline");
    const loading = c.messages.loadMore();
    c.pages[1]!.reject(failure);
    await expect(loading).resolves.toBeUndefined();
    expect(c.snapshot()).toMatchObject({
      error: failure,
      loadingMore: false,
      hasMore: true,
    });
  });
});

describe("createChannelMessages sends", () => {
  it("an acknowledged send is neither edited nor out of order when the server copy follows", async () => {
    const c = open();
    c.pages[0]!.resolve({ messages: [makeMessage(11)], hasMore: false });
    await flush();
    c.messages.send({ content: "hello" });
    c.client.emit("message", makeMessage(12, { channelId: "ch1" }));
    c.sends[0]!.ack(13, "2026-10-03T00:00:10.000Z");
    await flush();
    c.client.emit("message", {
      ...c.sends[0]!.local,
      id: 13,
      createdAt: "2026-10-03T00:00:10.000Z",
      updatedAt: "2026-10-03T00:00:10.000Z",
      sendingStatus: "sent",
    });
    const sent = c.snapshot().messages;
    expect(sent.map((m) => m.id)).toEqual([11, 12, 13]);
    expect(isEdited(sent[2]!)).toBe(false);
  });

  it("marks a rejected send failed and resends it under the same clientMsgId", async () => {
    const c = open();
    c.messages.send({ content: "retry me", metadata: { k: 1 } });
    c.sends[0]!.fail(new Error("timeout"));
    await flush();
    const failed = c.snapshot().messages[0]!;
    expect(failed.sendingStatus).toBe("failed");
    c.messages.resend(failed.clientMsgId);
    expect(c.snapshot().messages[0]!.sendingStatus).toBe("pending");
    expect(c.sends[1]!.params).toMatchObject({
      content: "retry me",
      metadata: { k: 1 },
      clientMsgId: failed.clientMsgId,
    });
    c.sends[1]!.ack(5, "2026-10-03T00:00:10.000Z");
    await flush();
    expect(c.snapshot().messages).toMatchObject([
      { id: 5, sendingStatus: "sent" },
    ]);
  });
});

describe("createChannelMessages streams and connection", () => {
  it("drops placeholders on every non-connected state and on expiry", () => {
    for (const state of [
      "connecting",
      "reconnecting",
      "disconnected",
      "unauthorized",
    ] as const) {
      const c = open();
      c.client.emit("streamUpdated", agentStream);
      expect(c.snapshot().messages).toHaveLength(1);
      c.client.emit("connectionState", state);
      expect(c.snapshot().messages, state).toEqual([]);
    }
    const c = open();
    c.client.emit("streamUpdated", agentStream);
    c.client.emit("streamExpired", {
      channelId: "ch1",
      streamId: "s1",
      senderId: "agent",
    });
    expect(c.snapshot().messages).toEqual([]);
  });

  it("refetches after a reconnect and ignores a response from a connection lost again", async () => {
    const c = open();
    c.pages[0]!.resolve({ messages: [makeMessage(1)], hasMore: false });
    await flush();
    c.client.emit("connectionState", "reconnecting");
    c.client.emit("connectionState", "connected");
    expect(c.pages).toHaveLength(2);
    c.client.emit("connectionState", "reconnecting");
    c.pages[1]!.resolve({
      messages: [makeMessage(1, { content: "stale" })],
      hasMore: false,
    });
    await flush();
    expect(c.snapshot().messages[0]!.content).toBe("message 1");
  });

  it("listens only while subscribed", () => {
    const c = open();
    expect(c.client.subscribers("message")).toBe(1);
    c.stop();
    expect(c.client.subscribers("message")).toBe(0);
    expect(c.client.subscribers("streamExpired")).toBe(0);
  });
});
