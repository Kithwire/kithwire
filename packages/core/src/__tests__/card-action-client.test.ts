import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { RequestSupersededError } from "../client/errors";
import { UUID_RE } from "../protocol/validation";
import { StubTransport } from "./support/stub-transport";
import { memoryStorage } from "./support/memory-storage";

function setup() {
  const { storage, values } = memoryStorage();
  const transport = new StubTransport();
  const client = new ChatClientImpl(
    transport,
    "http://localhost",
    async () => "token",
    storage,
  );
  return { transport, client, storage, values };
}

// Attach a settle tracker without letting an eventual rejection go unhandled.
function track(promise: Promise<void>) {
  const state = { resolved: false, error: undefined as Error | undefined };
  promise.then(
    () => {
      state.resolved = true;
    },
    (err: Error) => {
      state.error = err;
    },
  );
  return state;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("sendCardAction", () => {
  it("sends a snake_case card.action frame with a UUID ref", () => {
    const { transport, client } = setup();
    transport.change("connected");
    void client
      .sendCardAction("aaaaaaaa-0000-4000-8000-000000000001", 42, "confirm", {
        slot: "10:00",
      })
      .catch(() => {});
    const [frame] = transport.sent("card.action");
    expect(frame).toMatchObject({
      type: "card.action",
      channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
      message_id: 42,
      action: "confirm",
      data: { slot: "10:00" },
    });
    expect(frame?.ref).toMatch(UUID_RE);
    client.disconnect();
  });

  it("resolves on card.ack with the matching ref", async () => {
    const { transport, client } = setup();
    transport.change("connected");
    const promise = client.sendCardAction(
      "aaaaaaaa-0000-4000-8000-000000000001",
      42,
      "confirm",
      {},
    );
    const ref = transport.sent("card.action")[0]!.ref;
    transport.emit({ type: "card.ack", ref, message_id: 42 });
    await expect(promise).resolves.toBeUndefined();
  });

  it("ignores a card.ack with a different ref", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    transport.change("connected");
    const state = track(
      client.sendCardAction(
        "aaaaaaaa-0000-4000-8000-000000000001",
        42,
        "confirm",
        {},
      ),
    );
    transport.emit({ type: "card.ack", ref: "some-other-ref", message_id: 42 });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.resolved).toBe(false);
    expect(state.error).toBeUndefined();
    // The original ack still settles it afterwards.
    transport.emit({
      type: "card.ack",
      ref: transport.sent("card.action")[0]!.ref,
      message_id: 42,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.resolved).toBe(true);
  });

  it("rejects with the server message on error with the matching ref", async () => {
    const { transport, client } = setup();
    transport.change("connected");
    const promise = client.sendCardAction(
      "aaaaaaaa-0000-4000-8000-000000000001",
      42,
      "confirm",
      {},
    );
    const ref = transport.sent("card.action")[0]!.ref;
    transport.emit({
      type: "error",
      ref,
      code: 4003,
      message: "Not a participant",
    });
    await expect(promise).rejects.toThrow("Not a participant");
  });

  it("rejects after the configured send timeout", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    client.configure({ timeouts: { sendMs: 1_000 } });
    transport.change("connected");
    const state = track(
      client.sendCardAction(
        "aaaaaaaa-0000-4000-8000-000000000001",
        42,
        "confirm",
        {},
      ),
    );
    await vi.advanceTimersByTimeAsync(999);
    expect(state.error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(state.error?.message).toBe("Card action timeout");
  });

  it("rejects immediately and sends nothing when not connected", async () => {
    const { transport, client, values } = setup();
    await expect(
      client.sendCardAction(
        "aaaaaaaa-0000-4000-8000-000000000001",
        42,
        "confirm",
        {},
      ),
    ).rejects.toThrow("Not connected");
    expect(transport.frames).toHaveLength(0);
    // Nothing persisted to the OfflineQueue's storage either.
    expect([...values.keys()].some((k) => k.includes("queue"))).toBe(false);
    // Connecting later replays nothing: a Card Action is a one-shot decision.
    transport.change("connected");
    expect(transport.frames.filter((f) => f.type !== "sync.request")).toEqual(
      [],
    );
  });

  it("rejects while reconnecting", async () => {
    const { transport, client } = setup();
    transport.change("connected");
    transport.change("reconnecting");
    await expect(
      client.sendCardAction(
        "aaaaaaaa-0000-4000-8000-000000000001",
        42,
        "confirm",
        {},
      ),
    ).rejects.toThrow("Not connected");
    expect(transport.sent("card.action")).toHaveLength(0);
  });

  it("rejects an in-flight card action on transient disconnect and never replays it, while message.send still replays", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    transport.change("connected");
    const pendingMessage = client.sendMessage(
      "aaaaaaaa-0000-4000-8000-000000000001",
      { content: "hi" },
    );
    const messageSettled = track(pendingMessage.promise.then(() => {}));
    const cardState = track(
      client.sendCardAction(
        "aaaaaaaa-0000-4000-8000-000000000001",
        42,
        "confirm",
        {},
      ),
    );
    const sentBefore = transport.frames.length;
    expect(sentBefore).toBe(2);

    transport.change("reconnecting");
    await vi.advanceTimersByTimeAsync(0);
    expect(cardState.error?.message).toBe("Disconnected");
    // The message stays pending through the disconnect, exactly as before.
    expect(messageSettled.resolved).toBe(false);
    expect(messageSettled.error).toBeUndefined();

    transport.change("connected");
    const replayed = transport.frames.slice(sentBefore);
    expect(replayed.filter((f) => f.type === "card.action")).toHaveLength(0);
    expect(replayed.filter((f) => f.type === "message.send")).toHaveLength(1);
    // Card actions never contribute a sync cursor of their own.
    expect(replayed[0]).toEqual({
      type: "sync.request",
      channels: [
        { channel_id: "aaaaaaaa-0000-4000-8000-000000000001", last_msg_id: 0 },
      ],
    });
  });

  it("rejects an in-flight card action on explicit disconnect", async () => {
    const { transport, client } = setup();
    transport.change("connected");
    const promise = client.sendCardAction(
      "aaaaaaaa-0000-4000-8000-000000000001",
      42,
      "confirm",
      {},
    );
    await client.disconnect();
    await expect(promise).rejects.toThrow(
      "Connection closed before server acknowledged message",
    );
  });

  it("does not let a card.ack settle a pending message.send or vice versa", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    transport.change("connected");
    const pendingMessage = client.sendMessage(
      "aaaaaaaa-0000-4000-8000-000000000001",
      {
        content: "hi",
        clientMsgId: "msg-1",
      },
    );
    const messageState = track(pendingMessage.promise.then(() => {}));
    const cardState = track(
      client.sendCardAction(
        "aaaaaaaa-0000-4000-8000-000000000001",
        42,
        "confirm",
        {},
      ),
    );
    const ref = transport.sent("card.action")[0]!.ref;
    // A card.ack aimed at the message key and a message.ack aimed at the card ref.
    transport.emit({ type: "card.ack", ref: "msg-1", message_id: 42 });
    transport.emit({
      type: "message.ack",
      ref: "unused",
      id: 7,
      client_msg_id: ref,
      channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(messageState.resolved).toBe(false);
    expect(cardState.resolved).toBe(false);
  });
});

describe("card events", () => {
  it("publishes a camelCase CardActionEvent to onCardActioned subscribers", () => {
    const { transport, client } = setup();
    const handler = vi.fn();
    client.onCardActioned(handler);
    transport.emit({
      type: "card.actioned",
      channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
      message_id: 42,
      action: "confirm",
      data: { slot: "10:00" },
      user_id: "user-2",
      at: "2026-01-01T00:00:00.000Z",
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      channelId: "aaaaaaaa-0000-4000-8000-000000000001",
      messageId: 42,
      action: "confirm",
      data: { slot: "10:00" },
      userId: "user-2",
      at: "2026-01-01T00:00:00.000Z",
    });
  });

  it("stops delivering after unsubscribe", () => {
    const { transport, client } = setup();
    const handler = vi.fn();
    const unsub = client.onCardActioned(handler);
    unsub();
    transport.emit({
      type: "card.actioned",
      channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
      message_id: 42,
      action: "confirm",
      data: {},
      user_id: "user-2",
      at: "2026-01-01T00:00:00.000Z",
    });
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("connection lifecycle", () => {
  it("does not open a socket after disconnect while obtaining a token", async () => {
    const transport = new StubTransport(true);
    const client = new ChatClientImpl(
      transport,
      "http://localhost",
      async () => "token",
      memoryStorage().storage,
    );
    const pending = client.connect("alice");
    await client.disconnect();
    await expect(pending).rejects.toBeInstanceOf(RequestSupersededError);
    expect(client.connectionState).toBe("disconnected");
  });
});
