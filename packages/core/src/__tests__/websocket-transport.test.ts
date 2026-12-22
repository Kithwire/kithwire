import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WebSocketTransport } from "../transport/websocket-transport";
import { fromWebSocket } from "../transport/socket";
import type { ConnectionState } from "../transport/types";
import { FakeSockets } from "./support/fake-sockets";

let sockets: FakeSockets;
const latest = () => sockets.latest();
/** Waits the whole backoff ceiling, so the schedule below is exact. */
const transportWithFakes = () =>
  new WebSocketTransport({ createSocket: sockets.create, random: () => 1 });

describe("WebSocketTransport", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sockets = new FakeSockets();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not resurrect a socket when token refresh finishes after disconnect", async () => {
    let resolveToken!: (token: string) => void;
    const transport = transportWithFakes();
    transport.connect(
      "ws://gw/ws",
      "old",
      () =>
        new Promise((resolve) => {
          resolveToken = resolve;
        }),
    );
    latest().open();
    latest().drop();
    await vi.advanceTimersByTimeAsync(1000);
    transport.disconnect();
    resolveToken("new");
    await Promise.resolve();
    expect(sockets.all).toHaveLength(1);
    expect(transport.state).toBe("disconnected");
  });

  it("offers the kithwire protocol and the token subprotocol", () => {
    const transport = transportWithFakes();
    transport.connect("ws://gw/ws", "jwt-1");
    expect(latest().protocols).toEqual(["kithwire", "kithwire-token.jwt-1"]);
  });

  it("walks disconnected → connecting → connected and only sends when connected", () => {
    const transport = transportWithFakes();
    const states: ConnectionState[] = [];
    transport.onStateChange((s) => states.push(s));

    transport.connect("ws://gw/ws", "jwt");
    transport.send({ type: "typing.start", channel_id: "c1" });
    expect(latest().sent).toEqual([]);

    latest().open();
    transport.send({ type: "typing.start", channel_id: "c1" });
    expect(latest().sent).toHaveLength(1);
    expect(states).toEqual(["connecting", "connected"]);
  });

  it("reconnects with doubling backoff capped at 30s and a refreshed token", async () => {
    let tokenVersion = 1;
    const tokenProvider = vi.fn(async () => `jwt-${++tokenVersion}`);
    const transport = transportWithFakes();
    transport.connect("ws://gw/ws", "jwt-1", tokenProvider);
    latest().open();

    const expectedDelays = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
    for (const delay of expectedDelays) {
      const before = sockets.all.length;
      latest().drop();
      expect(transport.state).toBe("reconnecting");

      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sockets.all).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets.all).toHaveLength(before + 1);
    }
    expect(latest().protocols[1]).toBe(`kithwire-token.jwt-${tokenVersion}`);

    latest().open();
    expect(transport.state).toBe("connected");
  });

  it("waits a random part of each doubling ceiling (full jitter)", async () => {
    const draws = [0.25, 0.5, 0];
    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      random: () => draws.shift() ?? 1,
    });
    transport.connect("ws://gw/ws", "jwt");
    latest().open();
    for (const wait of [250, 1000, 0]) {
      const before = sockets.all.length;
      latest().drop();
      if (wait > 0) {
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(sockets.all).toHaveLength(before);
      }
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets.all).toHaveLength(before + 1);
    }
  });

  it("resets the backoff after a successful reconnect", async () => {
    const transport = transportWithFakes();
    transport.connect("ws://gw/ws", "jwt");
    latest().open();

    latest().drop();
    await vi.advanceTimersByTimeAsync(1000);
    latest().drop();
    await vi.advanceTimersByTimeAsync(2000);
    latest().open();

    const before = sockets.all.length;
    latest().drop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets.all).toHaveLength(before + 1);
  });

  it("does not reconnect after an intentional disconnect", async () => {
    const transport = transportWithFakes();
    transport.connect("ws://gw/ws", "jwt");
    latest().open();

    transport.disconnect();
    expect(transport.state).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(60000);
    expect(sockets.all).toHaveLength(1);
  });

  it("detaches handlers from a superseded socket before reconnecting", async () => {
    const transport = transportWithFakes();
    const states: ConnectionState[] = [];
    transport.onStateChange((s) => states.push(s));
    transport.connect("ws://gw/ws", "jwt");
    const first = latest();
    first.open();

    first.drop();
    await vi.advanceTimersByTimeAsync(1000);
    const second = latest();
    expect(second).not.toBe(first);
    expect(first.attached).toBe(false);

    second.open();
    expect(states.at(-1)).toBe("connected");
  });
});

describe("fromWebSocket", () => {
  it("relays open, message and close events until detached", () => {
    const ws = {
      onopen: null as (() => void) | null,
      onmessage: null as ((event: { data: unknown }) => void) | null,
      onclose: null as
        | ((event: { code: number; reason: string }) => void)
        | null,
      onerror: null as (() => void) | null,
    };
    const seen: string[] = [];
    const socket = fromWebSocket(ws as unknown as WebSocket);
    socket.attach({
      onOpen: () => seen.push("open"),
      onMessage: (data) => seen.push(`message:${String(data)}`),
      onClose: (code, reason) => seen.push(`close:${code}:${reason}`),
    });
    ws.onopen?.();
    ws.onmessage?.({ data: "frame" });
    ws.onclose?.({ code: 1006, reason: "lost" });
    socket.detach();
    expect(seen).toEqual(["open", "message:frame", "close:1006:lost"]);
    expect(ws).toEqual({
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    });
  });
});
