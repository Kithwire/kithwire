import React, { act } from "react";
import { describe, it, expect } from "vitest";
import { create } from "react-test-renderer";
import type { Message } from "@kithwire/chat-core";
import { normalizeMessage } from "@kithwire/chat-core";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { ChatProvider } from "../providers/ChatProvider";
import { useMessages } from "../hooks/useMessages";

// A card loaded from REST history (string BIGINT id, as pg emits from raw
// rows) must pick up an answer recorded while this client was offline.
const historyCard = normalizeMessage({
  id: "42",
  channel_id: "ch1",
  sender_id: "u1",
  type: "custom",
  custom_type: "action_card",
  content: "",
  client_msg_id: "c42",
  created_at: "2026-01-01T00:00:00Z",
});
const RECORD = {
  user_id: "u2",
  action: "accept",
  data: {},
  at: "2026-01-01T00:01:00Z",
};

// A connected client answering history requests with `pages`, in order.
function makeClient(pages: Message[][]) {
  const client = new FakeChatClient();
  client.connectionState = "connected";
  client.answerGetMessages = async () => ({
    messages: pages.shift() ?? [],
    hasMore: false,
  });
  return client;
}

// The history requests the SDK sent.
const historyRequests = (client: FakeChatClient) =>
  client.sent.filter((sent) => sent.type === "get.messages");

let latest: Message[] = [];
function Probe() {
  const { messages } = useMessages("ch1");
  latest = messages;
  return null;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useMessages refreshes durable card answers after a reconnect", () => {
  it("re-fetches the latest page on reconnect and adopts the recorded _actions", async () => {
    const answered: Message = {
      ...historyCard,
      metadata: { _actions: [RECORD] },
      updatedAt: "2026-01-01T00:02:00Z",
    };
    const client = makeClient([[historyCard], [answered]]);

    await act(async () => {
      create(
        <ChatProvider client={client} userId="u1">
          <Probe />
        </ChatProvider>,
      );
    });
    await flush();
    expect(historyRequests(client)).toHaveLength(1);
    expect(latest[0]?.id).toBe(42);
    expect(latest[0]?.metadata["_actions"]).toBeUndefined();

    // Bob answers while we are offline; nothing is replayed for it.
    await act(async () => {
      client.emit("connectionState", "reconnecting");
    });
    expect(historyRequests(client)).toHaveLength(1);

    await act(async () => {
      client.emit("connectionState", "connected");
    });
    await flush();
    expect(historyRequests(client)).toHaveLength(2);
    expect(latest).toHaveLength(1);
    expect(latest[0]?.metadata["_actions"]).toEqual([RECORD]);
  });

  it("re-fetches once per disconnect → connected cycle, not per connected notification", async () => {
    const client = makeClient([[historyCard], [historyCard], [historyCard]]);
    await act(async () => {
      create(
        <ChatProvider client={client} userId="u1">
          <Probe />
        </ChatProvider>,
      );
    });
    await flush();

    await act(async () => {
      client.emit("connectionState", "reconnecting");
      client.emit("connectionState", "connected");
      client.emit("connectionState", "connected");
    });
    await flush();
    expect(historyRequests(client)).toHaveLength(2);

    await act(async () => {
      client.emit("connectionState", "disconnected");
      client.emit("connectionState", "connected");
    });
    await flush();
    expect(historyRequests(client)).toHaveLength(3);
  });

  it("does not re-fetch on a connected notification without a preceding disconnect", async () => {
    const client = makeClient([[historyCard]]);
    await act(async () => {
      create(
        <ChatProvider client={client} userId="u1">
          <Probe />
        </ChatProvider>,
      );
    });
    await flush();
    await act(async () => {
      client.emit("connectionState", "connected");
    });
    await flush();
    expect(historyRequests(client)).toHaveLength(1);
  });
});
