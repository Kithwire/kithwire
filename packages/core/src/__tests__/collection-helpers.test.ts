import { describe, expect, it } from "vitest";
import { normalizeMessage } from "../client/normalize";
import { appendCardAction } from "../collection/card-actions";
import { messageReducer } from "../collection/message-reducer";
import { createReconnectTracker } from "../collection/reconnect-tracker";
import {
  getStreamSnapshot,
  selectActiveStreams,
  shouldClearStreams,
} from "../collection/stream-snapshot";
import type { CardActionEvent } from "../types/card";
import { makeMessage } from "../testing";

const event: CardActionEvent = {
  channelId: "ch1",
  messageId: 42,
  action: "accept",
  data: { slot: 1 },
  userId: "u1",
  at: "2026-01-01T00:01:00Z",
};
const card = makeMessage(42, {
  type: "custom",
  metadata: { title: "Refund" },
});

describe("appendCardAction", () => {
  it("appends a wire-shaped record and preserves other metadata", () => {
    expect(appendCardAction(card, event)!.metadata).toEqual({
      title: "Refund",
      _actions: [
        { user_id: "u1", action: "accept", data: { slot: 1 }, at: event.at },
      ],
    });
  });

  it("returns null for the same user and time, appends for a later answer", () => {
    const once = appendCardAction(card, event)!;
    expect(appendCardAction(once, event)).toBeNull();
    expect(
      appendCardAction(once, { ...event, at: "2026-01-01T00:02:00Z" })!
        .metadata["_actions"],
    ).toHaveLength(2);
  });

  it("replaces a malformed _actions value", () => {
    const malformed = makeMessage(42, { metadata: { _actions: "nope" } });
    expect(
      appendCardAction(malformed, event)!.metadata["_actions"],
    ).toHaveLength(1);
  });

  it("applies to a card loaded from string-id REST history", () => {
    const history = normalizeMessage({
      id: "42",
      channel_id: "ch1",
      sender_id: "u2",
      type: "custom",
      content: "",
      client_msg_id: "c42",
      created_at: "2026-01-01T00:00:00Z",
    });
    const state = messageReducer([history], { type: "card_actioned", event });
    expect(state[0]!.metadata["_actions"]).toHaveLength(1);
  });
});

describe("Stream helpers", () => {
  it("does not turn an ordinary pending send into a Stream", () => {
    const pending = makeMessage(0, {
      clientMsgId: "p1",
      sendingStatus: "pending",
    });
    const state = [pending];
    const next = messageReducer(state, {
      type: "stream",
      update: {
        channelId: "ch1",
        streamId: "p1",
        senderId: "u1",
        kind: "text",
        text: "x",
      },
      at: "2026-01-01T00:00:00Z",
    });
    expect(next).toBe(state);
  });

  it("reads a snapshot only when its fields have the snapshot's types", () => {
    const withStream = (stream: unknown) =>
      makeMessage(0, { metadata: { stream } });
    expect(
      getStreamSnapshot(withStream({ text: "a", reasoning: "b" })),
    ).toEqual({ text: "a", reasoning: "b" });
    expect(getStreamSnapshot(withStream({ text: 3 }))).toBeUndefined();
    expect(
      getStreamSnapshot(
        withStream({ activity: [{ label: "no id", status: "done" }] }),
      ),
    ).toBeUndefined();
    expect(getStreamSnapshot(withStream([]))).toBeUndefined();
  });

  it("selects only the channel's live placeholders", () => {
    const placeholder = messageReducer([], {
      type: "stream",
      update: {
        channelId: "ch1",
        streamId: "s1",
        senderId: "agent",
        kind: "text",
        text: "x",
      },
      at: "2026-01-01T00:00:00Z",
    })[0]!;
    const messages = [
      makeMessage(1),
      makeMessage(0, { clientMsgId: "own", sendingStatus: "pending" }),
      makeMessage(0, { clientMsgId: "no-stream", metadata: { agent: true } }),
      makeMessage(5, { metadata: { agent: true, stream: { text: "final" } } }),
      { ...placeholder, channelId: "ch2" },
      placeholder,
    ];
    expect(selectActiveStreams(messages, "ch1")).toEqual([placeholder]);
  });

  it("clears placeholders in every state but connected", () => {
    expect(
      (
        [
          "connected",
          "connecting",
          "reconnecting",
          "disconnected",
          "unauthorized",
        ] as const
      ).map(shouldClearStreams),
    ).toEqual([false, true, true, true, true]);
  });
});

describe("createReconnectTracker", () => {
  it("fires once per disconnect → connected cycle and not on the first connect", () => {
    const tracker = createReconnectTracker();
    expect(
      (["connected", "reconnecting", "connected", "connected"] as const).map(
        (state) => tracker.next(state),
      ),
    ).toEqual([false, false, true, false]);
  });
});
