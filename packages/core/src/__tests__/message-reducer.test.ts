import { describe, expect, it } from "vitest";
import { isEdited } from "../collection/edited";
import {
  messageReducer,
  type MessageAction,
} from "../collection/message-reducer";
import type { CardActionEvent } from "../types/card";
import type { Message } from "../types/message";
import type { StreamUpdate } from "../types/stream";
import { makeMessage } from "../testing";

const T0 = "2026-10-03T00:00:00.000Z";
const T1 = "2026-10-03T00:00:01.000Z";
const T2 = "2026-10-03T00:00:02.000Z";

function pending(
  clientMsgId: string,
  overrides: Partial<Message> = {},
): Message {
  return makeMessage(0, {
    clientMsgId,
    sendingStatus: "pending",
    createdAt: "2026-10-03T00:00:00.123Z",
    updatedAt: "2026-10-03T00:00:00.124Z",
    ...overrides,
  });
}

function update(overrides: Partial<StreamUpdate> = {}): StreamUpdate {
  return {
    channelId: "ch1",
    streamId: "stream-1",
    kind: "text",
    text: "Hel",
    senderId: "agent-1",
    ...overrides,
  };
}

const ACTIVITY_JSON =
  '[{"id":"a","label":"Searching","status":"running"},{"id":"b","label":"Reading","status":"pending"}]';

function apply(state: Message[], ...actions: MessageAction[]): Message[] {
  return actions.reduce(messageReducer, state);
}

const stream = (
  overrides: Partial<StreamUpdate> = {},
  at = T1,
): MessageAction => ({
  type: "stream",
  update: update(overrides),
  at,
});

describe("messageReducer sends", () => {
  it("add_pending appends, fail and retry flip the status", () => {
    let state = apply([], { type: "add_pending", message: pending("p1") });
    expect(state.map((m) => m.sendingStatus)).toEqual(["pending"]);
    state = apply(state, { type: "fail", clientMsgId: "p1" });
    expect(state[0]!.sendingStatus).toBe("failed");
    state = apply(state, { type: "retry", clientMsgId: "p1" });
    expect(state[0]!.sendingStatus).toBe("pending");
  });

  it("an acknowledged send is not edited: updatedAt takes the server createdAt", () => {
    const state = apply([pending("p1")], {
      type: "ack",
      clientMsgId: "p1",
      id: 42,
      createdAt: T1,
    });
    expect(state[0]).toMatchObject({
      id: 42,
      sendingStatus: "sent",
      createdAt: T1,
      updatedAt: T1,
    });
    expect(isEdited(state[0]!)).toBe(false);
  });

  it("the server copy arriving after the acknowledgement does not mark the message edited", () => {
    const state = apply(
      [pending("p1")],
      { type: "ack", clientMsgId: "p1", id: 42, createdAt: T1 },
      {
        type: "new",
        message: makeMessage(42, {
          clientMsgId: "p1",
          createdAt: T1,
          updatedAt: T1,
        }),
      },
    );
    expect(state).toHaveLength(1);
    expect(isEdited(state[0]!)).toBe(false);
  });

  it("an acknowledgement moves the confirmed send into id order", () => {
    const state = apply([pending("p1"), makeMessage(11)], {
      type: "ack",
      clientMsgId: "p1",
      id: 12,
      createdAt: T1,
    });
    expect(state.map((m) => m.id)).toEqual([11, 12]);
  });

  it("a late acknowledgement leaves an entry the server copy already confirmed alone", () => {
    const edited = makeMessage(42, { clientMsgId: "p1", updatedAt: T2 });
    const state = [edited];
    expect(
      apply(state, { type: "ack", clientMsgId: "p1", id: 42, createdAt: T1 }),
    ).toBe(state);
  });

  it("send transitions never touch a Stream placeholder with the same id", () => {
    const state = apply([], stream({ streamId: "p1" }));
    expect(
      apply(state, { type: "ack", clientMsgId: "p1", id: 5, createdAt: T1 }),
    ).toBe(state);
    expect(apply(state, { type: "fail", clientMsgId: "p1" })).toBe(state);
  });
});

describe("messageReducer server messages", () => {
  it("inserts a catch-up message in id order, ahead of unconfirmed entries", () => {
    const state = apply([makeMessage(5), pending("p1")], {
      type: "new",
      message: makeMessage(3),
    });
    expect(state.map((m) => m.id)).toEqual([3, 5, 0]);
  });

  it("drops a duplicate by id and by the sender's clientMsgId", () => {
    const state = [makeMessage(1, { clientMsgId: "c1" })];
    expect(apply(state, { type: "new", message: makeMessage(1) })).toBe(state);
    expect(
      apply(state, {
        type: "new",
        message: makeMessage(2, { clientMsgId: "c1" }),
      }),
    ).toBe(state);
  });

  it("confirms the sender's own pending send in place", () => {
    const state = apply([pending("p1")], {
      type: "new",
      message: makeMessage(9, { clientMsgId: "p1" }),
    });
    expect(state).toEqual([makeMessage(9, { clientMsgId: "p1" })]);
  });

  it("does not let another sender's message take over a pending send or an Agent's placeholder", () => {
    const state = apply([pending("p1")], stream({ streamId: "s1" }));
    const next = apply(
      state,
      {
        type: "new",
        message: makeMessage(7, { clientMsgId: "p1", senderId: "intruder" }),
      },
      {
        type: "new",
        message: makeMessage(8, { clientMsgId: "s1", senderId: "intruder" }),
      },
    );
    expect(next.map((m) => [m.id, m.senderId, m.clientMsgId])).toEqual([
      [7, "intruder", "p1"],
      [8, "intruder", "s1"],
      [0, "u1", "p1"],
      [0, "agent-1", "s1"],
    ]);
    expect(next[3]!.metadata["stream"]).toEqual({ text: "Hel" });
  });

  it("an edit replaces content, metadata and updatedAt, so the message reads as edited", () => {
    const state = apply([makeMessage(5)], {
      type: "updated",
      id: 5,
      content: "edited",
      metadata: { revision: 2 },
      updatedAt: T2,
    });
    expect(state[0]).toMatchObject({
      content: "edited",
      metadata: { revision: 2 },
      updatedAt: T2,
    });
    expect(isEdited(state[0]!)).toBe(true);
  });

  it("delete removes the message and tombstones never enter from any source", () => {
    const tombstone = makeMessage(6, { isDeleted: true });
    expect(apply([makeMessage(5)], { type: "deleted", id: 5 })).toEqual([]);
    expect(apply([], { type: "new", message: tombstone })).toEqual([]);
    expect(apply([], { type: "prepend", messages: [tombstone] })).toEqual([]);
    expect(
      apply([], {
        type: "refresh",
        refresh: {
          channelId: "ch1",
          messages: [tombstone],
          hasMore: false,
          protectedIds: [],
          deletedIds: [],
          updates: [],
          cardActions: [],
        },
      }),
    ).toEqual([]);
  });

  it("prepend adds older history, skipping ids and the sender's sends already present", () => {
    const state = apply([pending("p1"), makeMessage(10)], {
      type: "prepend",
      messages: [
        makeMessage(5),
        makeMessage(10),
        makeMessage(4, { clientMsgId: "p1" }),
      ],
    });
    expect(state.map((m) => m.id)).toEqual([5, 10, 0]);
  });
});

describe("messageReducer streams", () => {
  it("creates one placeholder stamped with the time the snapshot arrived", () => {
    const state = apply([makeMessage(1)], stream({}, T1));
    expect(state[1]).toEqual({
      id: 0,
      channelId: "ch1",
      senderId: "agent-1",
      type: "text",
      content: "Hel",
      metadata: { agent: true, stream: { text: "Hel" } },
      clientMsgId: "stream-1",
      isDeleted: false,
      createdAt: T1,
      updatedAt: T1,
      sendingStatus: "pending",
    });
  });

  it("snapshots replace per Kind and keep the placeholder's creation time", () => {
    const state = apply(
      [],
      stream({ kind: "reasoning", text: "thinking" }, T0),
      stream({ kind: "activity", text: ACTIVITY_JSON }, T1),
      stream({ text: "Answer" }, T1),
      stream({ kind: "reasoning", text: "rethinking" }, T2),
    );
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({
      content: "Answer",
      createdAt: T0,
      updatedAt: T2,
    });
    expect(state[0]!.metadata["stream"]).toEqual({
      text: "Answer",
      reasoning: "rethinking",
      activity: [
        { id: "a", label: "Searching", status: "running" },
        { id: "b", label: "Reading", status: "pending" },
      ],
    });
  });

  it("ignores activity that is not JSON, not items, or items without the gateway's required id", () => {
    const state = apply([], stream({ kind: "activity", text: ACTIVITY_JSON }));
    for (const text of [
      "{not json",
      '{"label":"x"}',
      '[{"label":"x","status":"done"}]',
    ])
      expect(apply(state, stream({ kind: "activity", text }))).toBe(state);
  });

  it("is scoped by channel and streamId", () => {
    const state = apply(
      [],
      stream(),
      stream({ streamId: "stream-2", text: "other" }),
      stream({ channelId: "ch2", text: "elsewhere" }),
    );
    expect(state.map((m) => m.content)).toEqual(["Hel", "other", "elsewhere"]);
  });

  it("only the Stream's sender may update or end its placeholder", () => {
    const state = apply([], stream({ text: "owner text" }));
    expect(
      apply(state, stream({ senderId: "other-user", text: "hijacked" })),
    ).toBe(state);
    const end = {
      type: "stream_ended",
      channelId: "ch1",
      streamId: "stream-1",
    } as const;
    expect(apply(state, { ...end, senderId: "other-user" })).toBe(state);
    expect(apply(state, { ...end, senderId: "agent-1" })).toEqual([]);
  });

  it("clear_streams keeps pending sends and confirmed messages and preserves identity when idle", () => {
    const state = apply(
      [makeMessage(7)],
      { type: "add_pending", message: pending("own") },
      stream(),
      stream({ streamId: "stream-2", kind: "reasoning", text: "r" }),
    );
    const cleared = apply(state, { type: "clear_streams" });
    expect(cleared.map((m) => m.clientMsgId)).toEqual(["client-7", "own"]);
    expect(apply(cleared, { type: "clear_streams" })).toBe(cleared);
  });

  it("the final Message replaces its placeholder and a late snapshot does not revive it", () => {
    const final = makeMessage(42, {
      clientMsgId: "stream-1",
      senderId: "agent-1",
      metadata: { agent: true, activity: [] },
    });
    const state = apply([makeMessage(7)], stream(), {
      type: "new",
      message: final,
    });
    expect(state).toEqual([makeMessage(7), final]);
    expect(apply(state, stream({ text: "stale" }))).toBe(state);
  });
});

describe("messageReducer card actions", () => {
  const event: CardActionEvent = {
    channelId: "ch1",
    messageId: 2,
    action: "accept",
    data: { note: "ok" },
    userId: "u2",
    at: T1,
  };
  const card = makeMessage(2, {
    type: "custom",
    metadata: { title: "Approve?" },
  });

  it("appends the wire record, preserving other metadata, once per user and time", () => {
    const state = apply([makeMessage(1), card], {
      type: "card_actioned",
      event,
    });
    expect(state[1]!.metadata).toEqual({
      title: "Approve?",
      _actions: [
        { user_id: "u2", action: "accept", data: { note: "ok" }, at: T1 },
      ],
    });
    expect(apply(state, { type: "card_actioned", event })).toBe(state);
  });

  it("is a no-op for an absent card or another channel", () => {
    const state = [card];
    expect(
      apply(state, {
        type: "card_actioned",
        event: { ...event, messageId: 9 },
      }),
    ).toBe(state);
    expect(
      apply(state, {
        type: "card_actioned",
        event: { ...event, channelId: "ch2" },
      }),
    ).toBe(state);
  });
});
