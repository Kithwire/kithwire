import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { ChatClientImpl, WebSocketTransport } from "@kithwire/chat-core";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { useMessages } from "../hooks/useMessages";

const channelId = "12345678-1234-1234-1234-123456789abc";
const history = {
  messages: [
    {
      id: 42,
      channel_id: channelId,
      sender_id: "bob",
      type: "text",
      content: "REST history remains available",
      created_at: "2026-10-03T00:00:00Z",
      updated_at: "2026-10-03T00:00:00Z",
    },
  ],
  has_more: false,
};
class BlockedSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: BlockedSocket[] = [];
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  onerror?: () => void;
  constructor() {
    BlockedSocket.instances.push(this);
  }
  send() {}
  close() {}
  establish() {
    this.readyState = 1;
    this.onopen?.();
    this.onmessage?.({
      data: JSON.stringify({
        type: "connection.established",
        user_id: "alice",
        connected_at: "2026-10-03T00:00:00Z",
      }),
    });
  }
}

let renderer: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  BlockedSocket.instances = [];
  vi.stubGlobal("WebSocket", BlockedSocket);
});
afterEach(async () => {
  await act(async () => {
    renderer?.unmount();
    renderer = undefined;
    await vi.runOnlyPendingTimersAsync();
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture() {
  const values = new Map<string, string>();
  const client = new ChatClientImpl(
    new WebSocketTransport(),
    "http://fixture.invalid",
    async () => "fixture-noncredential",
    {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
      getAllKeys: () => [...values.keys()],
    },
  );
  let current!: ReturnType<typeof useMessages>;
  function Probe() {
    current = useMessages(channelId);
    return null;
  }
  const tree = (withProbe: boolean) => (
    <KithwireChatProvider client={client} userId="alice">
      {withProbe ? <Probe /> : null}
    </KithwireChatProvider>
  );
  return { client, tree, current: () => current };
}

describe("provider initial REST history uses the real ChatClient", () => {
  it("loads the child history started before provider connect even when WebSocket stays blocked", async () => {
    const fetcher = vi.fn(
      async () => new Response(JSON.stringify(history), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetcher);
    const f = fixture();
    const order: string[] = [];
    const getMessages = f.client.getMessages.bind(f.client);
    const connect = f.client.connect.bind(f.client);
    vi.spyOn(f.client, "getMessages").mockImplementation((...args) => {
      order.push("history");
      return getMessages(...args);
    });
    vi.spyOn(f.client, "connect").mockImplementation((...args) => {
      order.push("connect");
      return connect(...args);
    });
    await act(async () => {
      renderer = create(f.tree(true));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(order.slice(0, 2)).toEqual(["history", "connect"]);
    expect(f.client.connectionState).toBe("connecting");
    expect(BlockedSocket.instances).toHaveLength(1);
    expect(BlockedSocket.instances[0]?.readyState).toBe(
      BlockedSocket.CONNECTING,
    );
    expect
      .soft(f.current().messages)
      .toMatchObject([{ id: 42, content: "REST history remains available" }]);
    expect.soft(f.current().loading).toBe(false);
    expect.soft(fetcher).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(f.current().messages.map((message) => message.id)).toEqual([42]);
  });

  it("loads initial history requested during first connect even when its response arrives after the socket opens", async () => {
    let respond!: (response: Response) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    const f = fixture();
    await act(async () => {
      renderer = create(f.tree(false));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(f.client.connectionState).toBe("connecting");
    await act(async () => {
      renderer!.update(f.tree(true));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetcher).toHaveBeenCalledOnce();
    await act(async () => {
      BlockedSocket.instances[0]!.establish();
      await vi.advanceTimersByTimeAsync(0);
      respond(new Response(JSON.stringify(history), { status: 200 }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(f.client.connectionState).toBe("connected");
    expect(f.current().messages).toMatchObject([
      { id: 42, content: "REST history remains available" },
    ]);
    expect(f.current().loading).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
