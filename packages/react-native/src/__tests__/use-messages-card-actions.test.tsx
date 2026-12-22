import React, { act } from "react";
import { describe, it, expect, beforeAll } from "vitest";
import { create } from "react-test-renderer";
import type {
  CardActionEvent,
  Message,
  MessageUpdate,
  PendingMessage,
  SendMessageParams,
} from "@kithwire/chat-core";
import { getCardActions, normalizeMessage } from "@kithwire/chat-core";
import { deferred, FakeChatClient } from "@kithwire/chat-core/testing";
import { ChatProvider } from "../providers/ChatProvider";
import { useMessages } from "../hooks/useMessages";

// A card as it comes back from REST history: pg emits BIGINT ids as decimal
// strings, so the id only compares with the numeric ids on card.actioned /
// message.updated because normalizeMessage coerces it.
function makeHistoryCard(overrides: Record<string, unknown> = {}): Message {
  return normalizeMessage({
    id: "42",
    channel_id: "ch1",
    sender_id: "u1",
    type: "custom",
    custom_type: "action_card",
    content: "Refund request",
    metadata: { title: "Refund" },
    client_msg_id: "c42",
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  });
}

const AT = "2026-01-01T00:01:00Z";

function makeEvent(overrides: Partial<CardActionEvent> = {}): CardActionEvent {
  return {
    channelId: "ch1",
    messageId: 42,
    action: "accept",
    data: {},
    userId: "u2",
    at: AT,
    ...overrides,
  };
}

/** The authoritative message.updated the gateway sends after recording. */
function makeUpdate(id = 42): MessageUpdate {
  return {
    id,
    channelId: "ch1",
    content: "Refund request",
    metadata: {
      title: "Refund",
      _actions: [{ user_id: "u2", action: "accept", data: {}, at: AT }],
    },
    updatedAt: "2026-01-01T00:02:00Z",
  };
}

// FakeChatClient names the first send's optimistic message local-1.
const LOCAL_ID = "local-1";

// A connected client with `history`; the first send waits for `ack`.
function makeClient(history: Message[]) {
  const client = new FakeChatClient("u1");
  client.connectionState = "connected";
  client.answerGetMessages = async () => ({
    messages: history,
    hasMore: false,
  });
  const sent = deferred<Message>();
  client.answerSend = () => sent.promise;
  return {
    client,
    emitCardActioned: (event: CardActionEvent) =>
      client.emit("cardActioned", event),
    emitUpdated: (update: MessageUpdate) =>
      client.emit("messageUpdated", update),
    ack: (message: Message) => sent.resolve(message),
  };
}

let latest: Message[] = [];
let send: ((params: SendMessageParams) => PendingMessage) | undefined;
function Probe() {
  const { messages, sendMessage } = useMessages("ch1");
  latest = messages;
  send = sendMessage;
  return null;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mount(client: FakeChatClient) {
  await act(async () => {
    create(
      <ChatProvider client={client} userId="u1">
        <Probe />
      </ChatProvider>,
    );
  });
  await flush();
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("useMessages applies another participant's card answer without a reload", () => {
  it("answers a REST-loaded card when card.actioned arrives before message.updated", async () => {
    const harness = makeClient([makeHistoryCard()]);
    await mount(harness.client);
    expect(latest[0]?.id).toBe(42);
    expect(getCardActions(latest[0]!)).toHaveLength(0);

    await act(async () => {
      harness.emitCardActioned(makeEvent());
    });
    expect(getCardActions(latest[0]!)).toEqual([
      { userId: "u2", action: "accept", data: {}, at: AT },
    ]);

    await act(async () => {
      harness.emitUpdated(makeUpdate());
    });
    expect(latest).toHaveLength(1);
    expect(getCardActions(latest[0]!)).toHaveLength(1);
    expect(latest[0]?.updatedAt).toBe("2026-01-01T00:02:00Z");
  });

  it("answers a REST-loaded card when message.updated arrives before card.actioned", async () => {
    const harness = makeClient([makeHistoryCard()]);
    await mount(harness.client);

    await act(async () => {
      harness.emitUpdated(makeUpdate());
    });
    expect(getCardActions(latest[0]!)).toHaveLength(1);

    // The optimistic event lands late; it must not be counted twice.
    await act(async () => {
      harness.emitCardActioned(makeEvent());
    });
    expect(latest).toHaveLength(1);
    expect(getCardActions(latest[0]!)).toEqual([
      { userId: "u2", action: "accept", data: {}, at: AT },
    ]);
  });

  it("answers a card this client sent once the ack has assigned its id", async () => {
    const harness = makeClient([]);
    await mount(harness.client);

    await act(async () => {
      send!({ content: "Refund request", customType: "action_card" });
    });
    expect(latest[0]?.id).toBe(0);

    await act(async () => {
      harness.ack({ ...makeHistoryCard(), clientMsgId: LOCAL_ID });
    });
    await flush();
    expect(latest[0]?.id).toBe(42);

    await act(async () => {
      harness.emitCardActioned(makeEvent());
    });
    await act(async () => {
      harness.emitUpdated(makeUpdate());
    });
    expect(latest).toHaveLength(1);
    expect(getCardActions(latest[0]!)).toEqual([
      { userId: "u2", action: "accept", data: {}, at: AT },
    ]);
  });
});
