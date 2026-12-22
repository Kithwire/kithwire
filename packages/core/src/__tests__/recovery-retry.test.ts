import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { reconcileRecoveryMessages } from "../client/reconcile-recovery";
import type { MessagesRefresh } from "../types/message";
import { StubTransport } from "./support/stub-transport";
import { memoryStorage } from "./support/memory-storage";
import { FetchStub } from "./support/fetch-stub";

const channelId = "12345678-1234-1234-1234-123456789abc";
const marker = "NON_CREDENTIAL_TEST_MARKER";

function wire(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    channel_id: channelId,
    sender_id: "bob",
    type: "custom",
    content: `row-${id}`,
    metadata: {},
    client_msg_id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    created_at: "2026-10-03T00:00:00Z",
    updated_at: "2026-10-03T00:00:00Z",
    ...extra,
  };
}
function response(messages = [wire(20000)], status = 200) {
  return new Response(JSON.stringify({ messages, has_more: true }), { status });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
async function fixture(provider: () => Promise<string> = async () => marker) {
  const transport = new StubTransport(true);
  const { storage } = memoryStorage();
  const client = new ChatClientImpl(
    transport,
    "http://fixture",
    provider,
    storage,
    {},
    { fetch: network.fetch },
  );
  const connecting = client.connect("alice");
  await vi.advanceTimersByTimeAsync(0);
  transport.emitWire({
    type: "connection.established",
    user_id: "alice",
    connected_at: "now",
  });
  await connecting;
  const refreshed = vi.fn<(refresh: MessagesRefresh) => void>();
  const messages = vi.fn();
  const closing = vi.fn();
  client.onMessagesRefreshed(refreshed);
  client.onMessage(messages);
  client.onConnectionClosing(closing);
  return { client, transport, refreshed, messages, closing };
}
function update(transport: StubTransport, id: number, content = `live-${id}`) {
  transport.emitWire({
    type: "message.updated",
    channel_id: channelId,
    id,
    content,
    metadata: { revision: "live" },
    updated_at: "during-request",
  });
}
function card(transport: StubTransport, id: number, at: string) {
  transport.emitWire({
    type: "card.actioned",
    channel_id: channelId,
    message_id: id,
    user_id: "bob",
    at,
    action: "confirm",
    data: {},
  });
}

let network = new FetchStub();
beforeEach(() => {
  vi.useFakeTimers();
  network = new FetchStub();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("bounded recovery retries on a healthy connection", () => {
  it.each([403, 404])(
    "retires an unavailable channel after HTTP %i instead of polling after reconnect",
    async (status) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(response([], status));
      network.use(fetcher);
      const f = await fixture();
      f.transport.recover(channelId);
      await vi.advanceTimersByTimeAsync(180000);
      expect(fetcher).toHaveBeenCalledOnce();
      f.transport.change("reconnecting");
      f.transport.change("connected");
      await vi.advanceTimersByTimeAsync(60000);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(f.refreshed).not.toHaveBeenCalled();
      expect(f.transport.frames).toEqual([]);
      await f.client.disconnect();
    },
  );

  it.each([403, 404])(
    "does not make healthy channel B wait behind unavailable A's HTTP %i backoff",
    async (status) => {
      const secondChannel = "22345678-1234-1234-1234-123456789abc";
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(response([], 503))
        .mockResolvedValueOnce(response([], status))
        .mockResolvedValue(
          response([wire(30000, { channel_id: secondChannel })]),
        );
      network.use(fetcher);
      const f = await fixture();
      f.transport.recover(channelId);
      await vi.advanceTimersByTimeAsync(0);
      f.transport.recover(secondChannel);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        `http://fixture/channels/${channelId}/messages?limit=100`,
        `http://fixture/channels/${channelId}/messages?limit=100`,
        `http://fixture/channels/${secondChannel}/messages?limit=100`,
      ]);
      expect(
        f.refreshed.mock.calls.map(([refresh]) => refresh.channelId),
      ).toEqual([secondChannel]);
      await vi.advanceTimersByTimeAsync(180000);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(f.messages).not.toHaveBeenCalled();
      await f.client.disconnect();
    },
  );

  it("clears pending hints and retry timing on an explicit disconnect", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response([], 503));
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    f.transport.recover("22345678-1234-1234-1234-123456789abc");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await f.client.disconnect();
    const connecting = f.client.connect("alice");
    await vi.advanceTimersByTimeAsync(0);
    f.transport.emitWire({
      type: "connection.established",
      user_id: "alice",
      connected_at: "now",
    });
    await connecting;
    await vi.advanceTimersByTimeAsync(180000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.refreshed).not.toHaveBeenCalled();
    await f.client.disconnect();
  });

  it("clears pending recovery when connect accepts a different user identity", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response([], 503));
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    const connecting = f.client.connect("bob");
    await vi.advanceTimersByTimeAsync(0);
    f.transport.emitWire({
      type: "connection.established",
      user_id: "bob",
      connected_at: "now",
    });
    await connecting;
    await vi.advanceTimersByTimeAsync(180000);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(f.refreshed).not.toHaveBeenCalled();
    await f.client.disconnect();
  });

  it("keeps provider failures transient even when their text or status resembles a forbidden HTTP response", async () => {
    const provider = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce(marker)
      .mockRejectedValueOnce(
        Object.assign(new Error("HTTP 403: provider unavailable"), {
          status: 403,
        }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error("HTTP 404: provider unavailable"), {
          status: 404,
        }),
      )
      .mockResolvedValue(marker);
    // The held token is refused once, so the retries ask the provider.
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValue(response());
    network.use(fetcher);
    const f = await fixture(provider);
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.refreshed).toHaveBeenCalledOnce();
    expect(f.client.connectionState).toBe("connected");
    await f.client.disconnect();
  });

  it("ignores the old socket's recovery hint while a different identity's token is pending", async () => {
    const blocked = deferred<string>();
    const provider = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce(marker)
      .mockImplementationOnce(() => blocked.promise)
      .mockResolvedValue(marker);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response());
    network.use(fetcher);
    const f = await fixture(provider);
    const connecting = f.client.connect("bob");
    f.transport.hint(channelId);
    blocked.resolve(marker);
    await vi.advanceTimersByTimeAsync(0);
    f.transport.emitWire({
      type: "connection.established",
      user_id: "bob",
      connected_at: "now",
    });
    await connecting;
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.refreshed).not.toHaveBeenCalled();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(f.refreshed).toHaveBeenCalledOnce();
    await f.client.disconnect();
  });

  it("preserves terminal authentication rejection rather than retiring a 401 recovery hint silently", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response([], 401));
    network.use(fetcher);
    const f = await fixture();
    const unauthorized = vi.fn();
    f.client.onAuthError(unauthorized);
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(180000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.client.connectionState).toBe("unauthorized");
    expect(unauthorized).toHaveBeenCalledOnce();
    expect(f.refreshed).not.toHaveBeenCalled();
  });

  it("retains the actual ignored-abort request bound across hint clearing and a fresh same-channel hint", async () => {
    const blocked = deferred<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => blocked.promise)
      .mockResolvedValue(response());
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    await f.client.disconnect();
    const connecting = f.client.connect("alice");
    await vi.advanceTimersByTimeAsync(0);
    f.transport.emitWire({
      type: "connection.established",
      user_id: "alice",
      connected_at: "now",
    });
    await connecting;
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledOnce();
    blocked.resolve(response([], 403));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.refreshed).toHaveBeenCalledOnce();
    expect(f.refreshed.mock.calls[0]![0].messages[0]!.id).toBe(20000);
    await f.client.disconnect();
  });

  it("retries an unseen channel's transient GET failure without replaying 20,000 messages", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response([], 503))
      .mockResolvedValue(response());
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.transport.frames).toEqual([]);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(
      fetcher.mock.calls.every(
        ([url]) =>
          url === `http://fixture/channels/${channelId}/messages?limit=100`,
      ),
    ).toBe(true);
    expect(f.refreshed).toHaveBeenCalledOnce();
    expect(f.transport.frames).toEqual([
      {
        type: "sync.request",
        channels: [{ channel_id: channelId, last_msg_id: 20000 }],
      },
    ]);
    expect(f.messages).not.toHaveBeenCalled();
    expect(f.closing).not.toHaveBeenCalled();
    expect(f.client.connectionState).toBe("connected");
    await f.client.disconnect();
  });

  it("caps exponential retry delay at 30 seconds and cancels it with the lifecycle", async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError("offline"));
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    let count = 1;
    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetcher).toHaveBeenCalledTimes(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(++count);
    }
    await f.client.disconnect();
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledTimes(count);
  });

  it("bounds a timed-out fetch without spawning more ignored-abort requests, then retries when it settles", async () => {
    const blocked = deferred<Response>();
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => blocked.promise)
      .mockResolvedValue(response([wire(20002)]));
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    const signal = fetcher.mock.calls[0]![1].signal as AbortSignal;
    await vi.advanceTimersByTimeAsync(10000);
    expect(signal.aborted).toBe(true);
    for (let id = 1; id <= 1000; id++) update(f.transport, id);
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(f.refreshed).not.toHaveBeenCalled();
    blocked.resolve(response());
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.refreshed.mock.calls[0]![0].messages[0]!.id).toBe(20002);
    expect(f.transport.frames).toEqual([
      {
        type: "sync.request",
        channels: [{ channel_id: channelId, last_msg_id: 20002 }],
      },
    ]);
    await f.client.disconnect();
  });

  it("keeps only one noncooperative provider while its deadline expires", async () => {
    const blocked = deferred<string>();
    const provider = vi
      .fn()
      .mockResolvedValueOnce(marker)
      .mockImplementationOnce(() => blocked.promise)
      .mockResolvedValue(marker);
    // The held token is refused once, so the refresh asks the provider.
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValue(response());
    network.use(fetcher);
    const f = await fixture(provider);
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(70000);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledOnce();
    for (let id = 1; id <= 1000; id++) update(f.transport, id);
    blocked.resolve(marker);
    await vi.advanceTimersByTimeAsync(1000);
    // Retries waited for the one provider call instead of starting another.
    expect(provider).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.refreshed).toHaveBeenCalledOnce();
    await f.client.disconnect();
  });

  it("does not overlap a dangling request with recovery on a new connection", async () => {
    const blocked = deferred<Response>();
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => blocked.promise)
      .mockResolvedValue(response([wire(20050)]));
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    f.transport.change("reconnecting");
    f.transport.change("connected");
    await vi.advanceTimersByTimeAsync(30000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    blocked.resolve(response());
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.refreshed).toHaveBeenCalledOnce();
    expect(f.refreshed.mock.calls[0]![0].messages[0]!.id).toBe(20050);
    await f.client.disconnect();
  });

  it("coalesces request-local edits/cards and overlays missing rows on the fresh page", async () => {
    const blocked = deferred<Response>();
    network.use(vi.fn<typeof fetch>(() => blocked.promise));
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 1000; i++) {
      update(f.transport, 20000, `latest-edit-${i}`);
      card(f.transport, 20001, "duplicate");
    }
    card(f.transport, 20000, "older-card");
    update(f.transport, 20000, "authoritative edit");
    card(f.transport, 20000, "after-edit");
    f.transport.emitWire({
      type: "message.deleted",
      channel_id: channelId,
      id: 20002,
    });
    blocked.resolve(
      response([
        wire(20000),
        wire(20001, { metadata: { revision: "offline-base" } }),
        wire(20002),
      ]),
    );
    await vi.advanceTimersByTimeAsync(0);
    const refresh = f.refreshed.mock.calls[0]![0];
    expect(refresh.protectedIds).toEqual([20000, 20001, 20002]);
    expect(refresh.deletedIds).toEqual([20002]);
    expect(refresh.updates?.map((edit) => edit.content)).toEqual([
      "authoritative edit",
    ]);
    expect(refresh.cardActions?.map((event) => event.at)).toEqual([
      "duplicate",
      "after-edit",
    ]);
    const merged = reconcileRecoveryMessages([], f.refreshed.mock.calls[0]![0]);
    expect(merged.map((message) => message.id)).toEqual([20000, 20001]);
    expect(merged[0]!.content).toBe("authoritative edit");
    expect(
      (merged[0]!.metadata._actions as Array<{ at: string }>).map(
        (event) => event.at,
      ),
    ).toEqual(["after-edit"]);
    expect(merged[1]!.metadata.revision).toBe("offline-base");
    expect(
      (merged[1]!.metadata._actions as Array<{ at: string }>).map(
        (event) => event.at,
      ),
    ).toEqual(["duplicate"]);
    await f.client.disconnect();
  });

  it("invalidates an overflowing journal and retries fresh instead of publishing a stale base", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    const signal = fetcher.mock.calls[0]![1].signal as AbortSignal;
    for (let id = 1; id <= 300; id++) update(f.transport, id);
    expect(signal.aborted).toBe(true);
    first.resolve(response([wire(1, { content: "stale-overflowed-base" })]));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.refreshed).not.toHaveBeenCalled();
    update(f.transport, 20000, "new request live edit");
    card(f.transport, 20001, "new request card");
    f.transport.emitWire({
      type: "message.deleted",
      channel_id: channelId,
      id: 20002,
    });
    second.resolve(response([wire(20000), wire(20001), wire(20002)]));
    await vi.advanceTimersByTimeAsync(0);
    const refresh = f.refreshed.mock.calls[0]![0];
    expect(refresh.protectedIds).toEqual([20000, 20001, 20002]);
    expect(
      reconcileRecoveryMessages([], refresh).map((message) => message.id),
    ).toEqual([20000, 20001]);
    await f.client.disconnect();
  });

  it("also bounds distinct card deltas for a single message", async () => {
    const blocked = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>(() => blocked.promise);
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 300; i++) card(f.transport, 20000, `action-${i}`);
    expect((fetcher.mock.calls[0]![1]!.signal as AbortSignal).aborted).toBe(
      true,
    );
    await f.client.disconnect();
    blocked.resolve(response());
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.refreshed).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("stops journaling after latest succeeds even while the sync response is pending", async () => {
    const fetcher = vi.fn().mockResolvedValue(response());
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    for (let id = 1; id <= 1000; id++) update(f.transport, id);
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledOnce();
    f.transport.emitWire({
      type: "sync.response",
      channel_id: channelId,
      messages: [],
      has_more: false,
    });
    await f.client.disconnect();
  });

  it("cancels recovery and ignores a late response after terminal authentication loss", async () => {
    const blocked = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>(() => blocked.promise);
    network.use(fetcher);
    const f = await fixture();
    const unauthorized = vi.fn();
    f.client.onAuthError(unauthorized);
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    update(f.transport, 20000);
    f.transport.change("unauthorized");
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    blocked.resolve(response());
    await vi.advanceTimersByTimeAsync(120000);
    expect(f.refreshed).not.toHaveBeenCalled();
    expect(f.transport.frames).toEqual([]);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(unauthorized).toHaveBeenCalledOnce();
    expect(f.client.connectionState).toBe("unauthorized");
  });

  it("replays and acknowledges queued messages while the latest GET is failing", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response([], 503));
    network.use(fetcher);
    const f = await fixture();
    f.transport.change("reconnecting");
    const sending = f.client.sendMessage(channelId, {
      content: "queued during reconnect",
    });
    expect(f.transport.frames).toEqual([]);
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.transport.frames).toEqual([
      expect.objectContaining({
        type: "message.send",
        content: "queued during reconnect",
        client_msg_id: sending.localMessage.clientMsgId,
      }),
    ]);
    f.transport.emitWire({
      type: "message.ack",
      channel_id: channelId,
      id: 20001,
      client_msg_id: sending.localMessage.clientMsgId,
      created_at: "2026-10-03T00:00:00Z",
    });
    await expect(sending.promise).resolves.toMatchObject({ id: 20001 });
    await vi.advanceTimersByTimeAsync(30000);
    expect(fetcher.mock.calls.length).toBeGreaterThan(1);
    expect(
      f.transport.frames.filter((frame) => frame.type === "message.send"),
    ).toHaveLength(1);
    expect(f.refreshed).not.toHaveBeenCalled();
    await f.client.disconnect();
  });

  it("starts no second request across 100 reconnects while one noncooperative request is pending", async () => {
    const blocked = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>(() => blocked.promise);
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 100; i++) {
      f.transport.change("reconnecting");
      f.transport.change("connected");
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(fetcher).toHaveBeenCalledOnce();
    await f.client.disconnect();
    blocked.resolve(response());
    await vi.advanceTimersByTimeAsync(120000);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(f.refreshed).not.toHaveBeenCalled();
  });

  it("retains a failed channel recovery when a later connection hints another channel", async () => {
    const secondChannel = "22345678-1234-1234-1234-123456789abc";
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([], 503))
      .mockResolvedValueOnce(response())
      .mockResolvedValue(
        response([wire(30000, { channel_id: secondChannel })]),
      );
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    f.transport.recover(secondChannel);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `http://fixture/channels/${channelId}/messages?limit=100`,
      `http://fixture/channels/${channelId}/messages?limit=100`,
      `http://fixture/channels/${secondChannel}/messages?limit=100`,
    ]);
    expect(
      f.refreshed.mock.calls.map(([refresh]) => refresh.channelId),
    ).toEqual([channelId, secondChannel]);
    expect(f.messages).not.toHaveBeenCalled();
    await f.client.disconnect();
  });

  it("allows REST history started before the first socket connection to establish its cursor", async () => {
    const blocked = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>(() => blocked.promise);
    network.use(fetcher);
    const transport = new StubTransport(true);
    const client = new ChatClientImpl(
      transport,
      "http://fixture",
      async () => marker,
      memoryStorage().storage,
      {},
      { fetch: network.fetch },
    );
    const history = client.getMessages(channelId, { limit: 100 });
    await vi.advanceTimersByTimeAsync(0);
    const connecting = client.connect("alice");
    await vi.advanceTimersByTimeAsync(0);
    transport.emitWire({
      type: "connection.established",
      user_id: "alice",
      connected_at: "now",
    });
    await connecting;
    blocked.resolve(response());
    await expect(history).resolves.toMatchObject({ messages: [{ id: 20000 }] });
    transport.change("reconnecting");
    transport.change("connected");
    expect(transport.frames).toEqual([
      {
        type: "sync.request",
        channels: [{ channel_id: channelId, last_msg_id: 20000 }],
      },
    ]);
    expect(fetcher).toHaveBeenCalledOnce();
    await client.disconnect();
  });

  it("lets another hinted channel complete while retaining and backing off a persistently failing channel", async () => {
    const secondChannel = "22345678-1234-1234-1234-123456789abc";
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      url === `http://fixture/channels/${channelId}/messages?limit=100`
        ? response([], 503)
        : response([wire(30000, { channel_id: secondChannel })]),
    );
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    f.transport.recover(secondChannel);
    await vi.advanceTimersByTimeAsync(1999);
    expect(f.refreshed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(
      f.refreshed.mock.calls.map(([refresh]) => refresh.channelId),
    ).toEqual([secondChannel]);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `http://fixture/channels/${channelId}/messages?limit=100`,
      `http://fixture/channels/${channelId}/messages?limit=100`,
      `http://fixture/channels/${secondChannel}/messages?limit=100`,
      `http://fixture/channels/${channelId}/messages?limit=100`,
    ]);
    await vi.advanceTimersByTimeAsync(3999);
    expect(fetcher).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(f.messages).not.toHaveBeenCalled();
    await f.client.disconnect();
  });

  it("serializes different channel hints behind one ignored-abort request and coalesces duplicate hints", async () => {
    const secondChannel = "22345678-1234-1234-1234-123456789abc";
    const blocked = deferred<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => blocked.promise)
      .mockResolvedValueOnce(response())
      .mockResolvedValue(
        response([wire(30000, { channel_id: secondChannel })]),
      );
    network.use(fetcher);
    const f = await fixture();
    f.transport.recover(channelId);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 100; i++) f.transport.recover(secondChannel);
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledOnce();
    blocked.resolve(response());
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(
      f.refreshed.mock.calls.map(([refresh]) => refresh.channelId),
    ).toEqual([channelId, secondChannel]);
    expect(f.transport.frames).toEqual([
      {
        type: "sync.request",
        channels: [{ channel_id: channelId, last_msg_id: 20000 }],
      },
      {
        type: "sync.request",
        channels: [{ channel_id: secondChannel, last_msg_id: 30000 }],
      },
    ]);
    await f.client.disconnect();
  });
});
