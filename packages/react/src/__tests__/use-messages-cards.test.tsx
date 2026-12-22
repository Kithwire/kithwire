import React, { act } from "react";
import { describe, it, expect } from "vitest";
import { create } from "react-test-renderer";
import type {
  CardActionEvent,
  Message,
  PendingMessage,
  SendMessageParams,
} from "@kithwire/chat-core";
import { getCardActions, normalizeMessage } from "@kithwire/chat-core";
import { deferred, FakeChatClient } from "@kithwire/chat-core/testing";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { useMessages } from "../hooks/useMessages";

// REST history rows arrive with a string BIGINT id; `normalizeMessage`
// coerces it, so the mounted list must match the numeric ids carried by
// `card.actioned` and `message.updated` without a reload.
function makeCard(overrides: Record<string, unknown> = {}): Message {
  return normalizeMessage({
    id: "42",
    channel_id: "ch1",
    sender_id: "u1",
    type: "custom",
    custom_type: "action_card",
    content: "",
    metadata: { title: "Book a slot" },
    client_msg_id: "c42",
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  });
}

const AT = "2026-01-01T00:01:00Z";

function makeEvent(messageId: number): CardActionEvent {
  return {
    channelId: "ch1",
    messageId,
    action: "accept",
    data: {},
    userId: "u2",
    at: AT,
  };
}

/** The authoritative `message.updated` the gateway sends after recording. */
function answeredCopy(card: Message): Message {
  return {
    ...card,
    metadata: {
      ...card.metadata,
      _actions: [{ user_id: "u2", action: "accept", data: {}, at: AT }],
    },
    updatedAt: "2026-01-01T00:01:01Z",
  };
}

// A connected client with `history`; the first send waits for `ack`.
function makeClient(history: Message[]) {
  const client = new FakeChatClient();
  client.connectionState = "connected";
  client.answerGetMessages = async () => ({
    messages: history,
    hasMore: false,
  });
  const sent = deferred<Message>();
  client.answerSend = () => sent.promise;
  return {
    client,
    emitMessageUpdated: (msg: Message) => client.emit("messageUpdated", msg),
    emitCardActioned: (event: CardActionEvent) =>
      client.emit("cardActioned", event),
    ack: (message: Message) => sent.resolve(message),
  };
}

let latest: Message[] = [];
let send: ((params: SendMessageParams) => PendingMessage) | null = null;

function Probe() {
  const { messages, sendMessage } = useMessages("ch1");
  latest = messages;
  send = sendMessage;
  return null;
}

async function mount(client: FakeChatClient) {
  await act(async () => {
    create(
      <KithwireChatProvider client={client} userId="u1">
        <Probe />
      </KithwireChatProvider>,
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function actionsOf(index = 0) {
  const message = latest[index];
  if (!message) throw new Error("no message at index " + index);
  return getCardActions(message);
}

describe("useMessages applies another participant's card answer without a reload", () => {
  it("adopts a card.actioned event for a card loaded from REST history", async () => {
    const harness = makeClient([makeCard()]);
    await mount(harness.client);
    expect(latest[0]?.id).toBe(42);
    expect(actionsOf()).toHaveLength(0);

    await act(async () => {
      harness.emitCardActioned(makeEvent(42));
    });
    expect(actionsOf()).toEqual([
      { userId: "u2", action: "accept", data: {}, at: AT },
    ]);
  });

  it("adopts a message.updated frame for a card loaded from REST history", async () => {
    const card = makeCard();
    const harness = makeClient([card]);
    await mount(harness.client);

    await act(async () => {
      harness.emitMessageUpdated(answeredCopy(card));
    });
    expect(actionsOf()).toHaveLength(1);
    expect(actionsOf()[0]?.userId).toBe("u2");
  });

  it("displays the action once when card.actioned lands before message.updated", async () => {
    const card = makeCard();
    const harness = makeClient([card]);
    await mount(harness.client);

    await act(async () => {
      harness.emitCardActioned(makeEvent(42));
      harness.emitMessageUpdated(answeredCopy(card));
    });
    expect(actionsOf()).toHaveLength(1);
  });

  it("displays the action once when message.updated lands before card.actioned", async () => {
    const card = makeCard();
    const harness = makeClient([card]);
    await mount(harness.client);

    await act(async () => {
      harness.emitMessageUpdated(answeredCopy(card));
      harness.emitCardActioned(makeEvent(42));
    });
    expect(actionsOf()).toHaveLength(1);
  });

  it("adopts an answer for a card this client just sent and had acknowledged", async () => {
    const harness = makeClient([]);
    await mount(harness.client);
    expect(latest).toHaveLength(0);

    await act(async () => {
      send?.({
        type: "custom",
        content: "",
        customType: "action_card",
        metadata: { title: "Book a slot" },
      });
    });
    expect(latest[0]?.id).toBe(0);

    const sent = makeCard({ id: "77", client_msg_id: "local-1" });
    await act(async () => {
      harness.ack(sent);
      await Promise.resolve();
    });
    expect(latest).toHaveLength(1);
    expect(latest[0]?.id).toBe(77);

    await act(async () => {
      harness.emitCardActioned(makeEvent(77));
      harness.emitMessageUpdated({
        ...answeredCopy(sent),
        clientMsgId: "local-1",
      });
    });
    expect(latest).toHaveLength(1);
    expect(actionsOf()).toEqual([
      { userId: "u2", action: "accept", data: {}, at: AT },
    ]);
  });
});
