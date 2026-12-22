import { describe, expect, it } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { InvalidPayloadError } from "../client/errors";
import type { CardActionEvent } from "../types/card";
import type { Message, MessageUpdate } from "../types/message";
import {
  normalizeMessage,
  normalizeMessageId,
  normalizeOptionalMessageId,
} from "../client/normalize";
import type { MessageSendFrame } from "../protocol/frames";
import { StubTransport } from "./support/stub-transport";
import { memoryStorage } from "./support/memory-storage";

// Postgres BIGINT ids reach JSON as decimal strings from raw driver rows.
// Every boundary must coerce them so ids compare with strict equality.

function setup() {
  const { storage } = memoryStorage();
  const transport = new StubTransport();
  const client = new ChatClientImpl(
    transport,
    "http://localhost",
    async () => "token",
    storage,
  );
  transport.change("connected");
  return { transport, client };
}

const CHANNEL = "11111111-1111-4111-8111-111111111111";

describe("normalizeMessageId", () => {
  it("coerces decimal strings and passes numbers through", () => {
    expect(normalizeMessageId("42")).toBe(42);
    expect(normalizeMessageId(42)).toBe(42);
    expect(normalizeOptionalMessageId(undefined)).toBeUndefined();
    expect(normalizeOptionalMessageId(null)).toBeUndefined();
    expect(normalizeOptionalMessageId("7")).toBe(7);
  });

  it.each([
    ["NaN", Number.NaN],
    ["an empty string", ""],
    ["a non-decimal string", "4x"],
    ["a negative string", "-1"],
    ["a fraction", 1.5],
    ["an unsafe integer string", "9007199254740993"],
    ["null", null],
  ])("refuses %s instead of producing a NaN or rounded id", (_, value) => {
    expect(() => normalizeMessageId(value)).toThrow(InvalidPayloadError);
  });

  it("refuses a message type the gateway's table cannot hold", () => {
    expect(() =>
      normalizeMessage({
        id: 1,
        channel_id: CHANNEL,
        sender_id: "u1",
        type: "voice",
        content: "",
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    ).toThrow("Invalid message type");
  });

  it("normalizeMessage yields numeric id and parentId from string input", () => {
    const msg = normalizeMessage({
      id: "42",
      channel_id: CHANNEL,
      sender_id: "u1",
      type: "custom",
      content: "",
      parent_id: "41",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    expect(msg.id).toBe(42);
    expect(msg.parentId).toBe(41);
  });
});

describe("id representation across client boundaries", () => {
  it("message.ack with a string id resolves a numeric Message.id that matches card.actioned", async () => {
    const { transport, client } = setup();
    const events: CardActionEvent[] = [];
    client.onCardActioned((event) => events.push(event));

    const pending = client.sendMessage(CHANNEL, {
      type: "custom",
      customType: "action_card",
      content: "",
    });
    const sent = transport.frames[0] as MessageSendFrame;
    transport.emitWire({
      type: "message.ack",
      ref: sent.ref,
      client_msg_id: sent.client_msg_id,
      channel_id: CHANNEL,
      id: "42",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const card: Message = await pending.promise;
    expect(card.id).toBe(42);

    transport.emitWire({
      type: "card.actioned",
      channel_id: CHANNEL,
      message_id: "42",
      action: "accept",
      data: {},
      user_id: "u2",
      at: "2026-01-01T00:00:01.000Z",
    });
    expect(events[0]?.messageId).toBe(42);
    expect(events[0]?.messageId === card.id).toBe(true);
  });

  it("message.updated and message.deleted carry numeric ids from string frames", () => {
    const { transport, client } = setup();
    const updates: MessageUpdate[] = [];
    const deleted: number[] = [];
    client.onMessageUpdated((u) => updates.push(u));
    client.onMessageDeleted((_ch, id) => deleted.push(id));

    transport.emitWire({
      type: "message.updated",
      id: "42",
      channel_id: CHANNEL,
      content: "after",
      metadata: { _actions: [] },
      updated_at: "2026-01-01T00:00:02.000Z",
    });
    transport.emitWire({
      type: "message.deleted",
      id: "43",
      channel_id: CHANNEL,
    });

    expect(updates[0]?.id).toBe(42);
    expect(deleted[0]).toBe(43);
  });

  it("read.updated carries a numeric lastReadMsgId", () => {
    const { transport, client } = setup();
    const seen: number[] = [];
    client.onReadUpdate((_ch, _user, id) => seen.push(id));
    transport.emitWire({
      type: "read.updated",
      channel_id: CHANNEL,
      user_id: "u2",
      last_read_msg_id: "9",
    });
    expect(seen[0]).toBe(9);
  });
});
