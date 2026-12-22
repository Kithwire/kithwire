import { describe, expect, it } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import type { ServerFrame } from "../protocol/frames";
import { WebSocketTransport } from "../transport/websocket-transport";
import type { Message } from "../types/message";
import { FakeSockets } from "./support/fake-sockets";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const channelId = "11111111-1111-4111-8111-111111111111";
const row = (id: number) => ({
  id,
  channel_id: channelId,
  sender_id: "bob",
  type: "text" as const,
  content: `row-${id}`,
  metadata: {},
  client_msg_id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
  created_at: "2026-10-05T00:00:00Z",
});

describe("a throwing subscriber", () => {
  it("does not stop delivery to other subscribers or the sync continuation", () => {
    const reported: unknown[] = [];
    const transport = new StubTransport();
    const client = new ChatClientImpl(
      transport,
      "http://gw",
      async () => "token",
      memoryStorage().storage,
      {},
      { reportError: (error) => reported.push(error) },
    );
    transport.change("connected");
    const failure = new Error("subscriber bug");
    client.onMessage(() => {
      throw failure;
    });
    const delivered: Message[] = [];
    client.onMessage((message) => delivered.push(message));
    transport.emit({
      type: "sync.response",
      channel_id: channelId,
      messages: [row(1), row(2)],
      has_more: true,
    });
    expect(delivered.map((message) => message.id)).toEqual([1, 2]);
    expect(transport.sent("sync.request")).toEqual([
      {
        type: "sync.request",
        channels: [{ channel_id: channelId, last_msg_id: 2 }],
      },
    ]);
    expect(reported).toEqual([failure, failure]);
  });

  it("does not stop the transport handing the frame to its other handlers", () => {
    const reported: unknown[] = [];
    const sockets = new FakeSockets();
    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      reportError: (error) => reported.push(error),
    });
    const failure = new Error("handler bug");
    transport.onFrame(() => {
      throw failure;
    });
    const received: ServerFrame[] = [];
    transport.onFrame((frame) => received.push(frame));
    transport.connect("ws://gw/ws", "token");
    sockets.latest().establish();
    expect(received.map((frame) => frame.type)).toEqual([
      "connection.established",
    ]);
    expect(reported).toEqual([failure]);
  });
});
