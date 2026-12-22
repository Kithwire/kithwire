import { describe, expect, it } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const channelId = "ch-a";
const row = (id: number) => ({
  id,
  channel_id: channelId,
  sender_id: "carol",
  type: "text",
  content: `row ${id}`,
  metadata: {},
  client_msg_id: `server-${id}`,
  created_at: "2026-10-05T00:00:00Z",
});
const page = (ids: number[], hasMore: boolean) => ({
  type: "sync.response",
  channel_id: channelId,
  messages: ids.map(row),
  has_more: hasMore,
});

function connected() {
  const transport = new StubTransport();
  new ChatClientImpl(
    transport,
    "http://gw",
    async () => "token",
    memoryStorage().storage,
  );
  transport.change("connected");
  return transport;
}

const requested = (transport: StubTransport) =>
  transport
    .sent("sync.request")
    .flatMap((request) => request.channels.map((c) => c.last_msg_id));

describe("sync continuation", () => {
  it("asks for the next page while pages move past the requested cursor", () => {
    const transport = connected();
    transport.emitWire(page([1, 2], true));
    transport.emitWire(page([3, 4], true));
    transport.emitWire(page([5], false));
    expect(requested(transport)).toEqual([2, 4]);
  });

  // Shrunk counterexample of chat-client.model.test.ts (seed 20261005): a
  // server that keeps answering with the same page made the client ask for
  // it again forever.
  it("stops asking when a page does not move past the cursor it asked for", () => {
    const transport = connected();
    transport.emitWire(page([1], true));
    transport.emitWire(page([1], true));
    transport.emitWire(page([1], true));
    transport.emitWire(page([], true));
    expect(requested(transport)).toEqual([1]);
  });
});
