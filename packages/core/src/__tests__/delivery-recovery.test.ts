import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { reconcileRecoveryMessages } from "../client/reconcile-recovery";
import { normalizeMessage } from "../client/normalize";
import { WebSocketTransport } from "../transport/websocket-transport";
import { FakeSockets } from "./support/fake-sockets";
import { memoryStorage } from "./support/memory-storage";
import { FetchStub } from "./support/fetch-stub";

function wireMessage(id: number) {
  return {
    id,
    channel_id: channelId,
    sender_id: "bob",
    type: "text",
    content: "fixture",
    metadata: {},
    client_msg_id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    created_at: "2026-10-03T00:00:00Z",
    updated_at: "2026-10-03T00:00:00Z",
  };
}
const channelId = "12345678-1234-1234-1234-123456789abc";
let sockets = new FakeSockets();
let network = new FetchStub();
beforeEach(() => {
  sockets = new FakeSockets();
  network = new FetchStub();
});
afterEach(() => {
  vi.useRealTimers();
});

const latestPage = () =>
  vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({ messages: [wireMessage(20000)], has_more: true }),
        { status: 200 },
      ),
  );
let pageRequests = latestPage();

async function clientFixture() {
  pageRequests = latestPage();
  network.use(pageRequests);
  vi.useFakeTimers();
  const client = new ChatClientImpl(
    new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
    "http://fixture",
    async () => "fake-noncredential",
    memoryStorage().storage,
    {},
    { fetch: network.fetch },
  );
  const connecting = client.connect("alice");
  await vi.advanceTimersByTimeAsync(0);
  sockets.at(0).open();
  sockets.at(0).receive({
    type: "connection.established",
    user_id: "alice",
    connected_at: "2026-10-03T00:00:00Z",
  });
  await connecting;
  return client;
}

describe("authorization churn recovery", () => {
  it("fetches only the latest page of a 20,000-message unseen channel without history notifications", async () => {
    const client = await clientFixture();
    const received = vi.fn();
    const refreshed = vi.fn();
    const closing = vi.fn();
    client.onMessage(received);
    client.onMessagesRefreshed(refreshed);
    client.onConnectionClosing(closing);
    sockets.at(0).serverClose(1011, `sync:${channelId}`);
    await vi.advanceTimersByTimeAsync(1000);
    const reopened = sockets.at(1);
    reopened.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(pageRequests).toHaveBeenCalledTimes(1);
    expect(pageRequests).toHaveBeenCalledWith(
      `http://fixture/channels/${channelId}/messages?limit=100`,
      expect.anything(),
    );
    expect(refreshed).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId,
        messages: [expect.objectContaining({ id: 20000 })],
        hasMore: true,
      }),
    );
    expect(reopened.frames).toEqual([
      {
        type: "sync.request",
        channels: [{ channel_id: channelId, last_msg_id: 20000 }],
      },
    ]);
    expect(received).not.toHaveBeenCalled();
    expect(closing).not.toHaveBeenCalled();
    reopened.receive({
      type: "sync.response",
      channel_id: channelId,
      has_more: false,
      messages: [wireMessage(20001)],
    });
    expect(received).toHaveBeenCalledOnce();
    reopened.receive({ type: "connection.closing", reason: "server_shutdown" });
    expect(closing).toHaveBeenCalledWith("server_shutdown");
    await client.disconnect();
  });

  it("refreshes mutations on a known cursor without skipping catch-up, and protects live changes", async () => {
    const client = await clientFixture();
    sockets.at(0).receive({
      ...wireMessage(20),
      type: "message.new",
      msg_type: "text",
    });
    let respond!: (response: Response) => void;
    network.use(
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      ),
    );
    const refreshed = vi.fn();
    const received = vi.fn();
    client.onMessagesRefreshed(refreshed);
    client.onMessage(received);
    sockets.at(0).serverClose(1011, `sync:${channelId}`);
    await vi.advanceTimersByTimeAsync(1000);
    const reopened = sockets.at(1);
    reopened.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(reopened.frames[0]).toEqual({
      type: "sync.request",
      channels: [{ channel_id: channelId, last_msg_id: 20 }],
    });
    reopened.receive({
      type: "message.deleted",
      channel_id: channelId,
      id: 21,
    });
    reopened.receive({
      type: "message.updated",
      channel_id: channelId,
      id: 20,
      content: "live edit",
      metadata: {},
      updated_at: "2026-10-03T10:00:00Z",
    });
    respond(
      new Response(
        JSON.stringify({
          messages: [wireMessage(20), wireMessage(21), wireMessage(20000)],
          has_more: true,
        }),
        { status: 200 },
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshed.mock.calls[0]![0].protectedIds).toEqual([21, 20]);
    expect(received).not.toHaveBeenCalled();
    reopened.receive({
      type: "sync.response",
      channel_id: channelId,
      has_more: true,
      messages: [wireMessage(22)],
    });
    expect(reopened.frames.at(-1)).toEqual({
      type: "sync.request",
      channels: [{ channel_id: channelId, last_msg_id: 22 }],
    });
    await client.disconnect();
  });

  it("retries a failed latest refresh on the next reconnect", async () => {
    const client = await clientFixture();
    network.use(
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError("offline"))
        .mockResolvedValue(
          new Response(
            JSON.stringify({ messages: [wireMessage(20000)], has_more: true }),
            { status: 200 },
          ),
        ),
    );
    const refreshed = vi.fn();
    client.onMessagesRefreshed(refreshed);
    sockets.at(0).serverClose(1011, `sync:${channelId}`);
    await vi.advanceTimersByTimeAsync(1000);
    sockets.at(1).open();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets.at(1).frames).toHaveLength(0);
    sockets.at(1).serverClose(1006, "");
    await vi.advanceTimersByTimeAsync(1000);
    sockets.at(2).open();
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshed).toHaveBeenCalledOnce();
    expect(sockets.at(2).frames[0]?.channels[0].last_msg_id).toBe(20000);
    await client.disconnect();
  });

  it("discards late HTTP history after a disconnect even when the fetch ignores abort", async () => {
    const client = await clientFixture();
    let respond!: (response: Response) => void;
    network.use(
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      ),
    );
    const refreshed = vi.fn();
    client.onMessagesRefreshed(refreshed);
    sockets.at(0).serverClose(1011, `sync:${channelId}`);
    await vi.advanceTimersByTimeAsync(1000);
    const reopened = sockets.at(1);
    reopened.open();
    await vi.advanceTimersByTimeAsync(0);
    await client.disconnect();
    respond(
      new Response(
        JSON.stringify({ messages: [wireMessage(20000)], has_more: true }),
        { status: 200 },
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshed).not.toHaveBeenCalled();
    expect(reopened.frames).toHaveLength(0);
  });

  it.each(["disconnect", "unauthorized"])(
    "does not accept delayed public history after %s",
    async (reason) => {
      const client = await clientFixture();
      let respond!: (response: Response) => void;
      network.use(
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              respond = resolve;
            }),
        ),
      );
      const history = client.getMessages(channelId, { limit: 100 });
      const rejected = expect(history).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(0);
      if (reason === "disconnect") await client.disconnect();
      else {
        sockets.at(0).serverClose(4001, "session_revoked");
        await vi.advanceTimersByTimeAsync(0);
        sockets.at(1).serverClose(4001, "session_revoked");
        expect(client.connectionState).toBe("unauthorized");
      }
      respond(
        new Response(
          JSON.stringify({ messages: [wireMessage(20000)], has_more: true }),
          { status: 200 },
        ),
      );
      await rejected;
      const connecting = client.connect("alice");
      await vi.advanceTimersByTimeAsync(0);
      const reopened = sockets.latest();
      reopened.open();
      reopened.receive({
        type: "connection.established",
        user_id: "alice",
        connected_at: "2026-10-03T00:00:00Z",
      });
      await connecting;
      expect(reopened.frames).toHaveLength(0);
      await client.disconnect();
    },
  );

  it("reconciles a bounded latest window while retaining pending, older and live-changed rows", () => {
    const message = (id: number) => normalizeMessage(wireMessage(id));
    const current = [
      message(1),
      message(19900),
      { ...message(19901), content: "live" },
      { ...message(99999), id: 0, sendingStatus: "pending" as const },
    ];
    const refresh = {
      channelId,
      messages: [message(19901), message(20000)],
      hasMore: true,
      protectedIds: [19901],
      deletedIds: [],
      updates: [],
      cardActions: [],
    };
    // Row19900 is older than the fetched window and remains; absent19999 is deleted.
    current.push(message(19999));
    const next = reconcileRecoveryMessages(current, refresh);
    expect(next.map((m) => m.id)).toEqual([1, 19900, 19901, 20000, 0]);
    expect(next.find((m) => m.id === 19901)?.content).toBe("live");
    expect(
      reconcileRecoveryMessages(current, { ...refresh, hasMore: false }).map(
        (m) => m.id,
      ),
    ).toEqual([19901, 20000, 0]);
  });

  it("preserves a tracked cursor and splits more than 100 recovery channels into valid sync requests", async () => {
    const client = await clientFixture();
    const old = sockets.at(0);
    for (let i = 0; i < 101; i++)
      old.receive({
        type: "message.new",
        channel_id: `channel-${i}`,
        id: i + 1,
        sender_id: "bob",
        msg_type: "text",
        content: "tracked",
        metadata: {},
        client_msg_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        created_at: "2026-10-03T00:00:00Z",
      });
    old.receive({
      type: "message.new",
      channel_id: channelId,
      id: 20,
      sender_id: "bob",
      msg_type: "text",
      content: "tracked",
      metadata: {},
      client_msg_id: "00000000-0000-4000-9000-000000000020",
      created_at: "2026-10-03T00:00:00Z",
    });
    old.serverClose(1011, `sync:${channelId}`);
    await vi.advanceTimersByTimeAsync(1000);
    const reopened = sockets.at(1);
    reopened.open();
    const requests = reopened.frames.filter(
      (frame) => frame.type === "sync.request",
    );
    expect(requests).toHaveLength(2);
    expect(requests.every((frame) => frame.channels.length <= 100)).toBe(true);
    expect(requests.flatMap((frame) => frame.channels)).toHaveLength(102);
    expect(requests[0]!.channels[0]).toEqual({
      channel_id: channelId,
      last_msg_id: 20,
    });
    await client.disconnect();
  });

  it.each([
    { code: 1011, reason: "sync:invalid" },
    { code: 1006, reason: `sync:${channelId}` },
  ])(
    "ignores malformed hints and hints on other close codes: %s",
    async (event) => {
      const client = await clientFixture();
      sockets.at(0).serverClose(event.code, event.reason);
      await vi.advanceTimersByTimeAsync(1000);
      sockets.at(1).open();
      expect(sockets.at(1).frames).toHaveLength(0);
      await client.disconnect();
    },
  );
});
