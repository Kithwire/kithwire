import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isEdited } from "../collection/edited";
import {
  messageReducer,
  type MessageAction,
} from "../collection/message-reducer";
import type { Message } from "../types/message";
import { fuzzParameters, fuzzTimeout, makeMessage } from "../testing";
import { pageRefresh } from "../collection/page-refresh";

const RUNS = fuzzParameters(200);
const ME = "me";
const SENDERS = [ME, "bob", "agent"] as const;

/**
 * The server's view: every id has one fixed sender and `client_msg_id`
 * (UNIQUE in Postgres). Ids 1–5 confirm this client's sends p1–p5, ids 6–8
 * finalize the Agent's Streams s1–s3, the rest are other traffic.
 */
function serverMessage(id: number): Message {
  const createdAt = new Date(Date.UTC(2026, 9, 3, 0, 0, id)).toISOString();
  const send =
    id <= 5
      ? { senderId: ME, clientMsgId: `p${id}` }
      : id <= 8
        ? { senderId: "agent", clientMsgId: `s${id - 5}` }
        : { senderId: SENDERS[id % 3]!, clientMsgId: `c${id}` };
  return makeMessage(id, { ...send, createdAt, updatedAt: createdAt });
}

function localSend(k: number): Message {
  return makeMessage(0, {
    senderId: ME,
    clientMsgId: `p${k}`,
    content: `message ${k}`,
    sendingStatus: "pending",
    createdAt: "2026-10-03T00:00:00.100Z",
    updatedAt: "2026-10-03T00:00:00.101Z",
  });
}

const id = fc.integer({ min: 1, max: 20 });
const sendIndex = fc.integer({ min: 1, max: 5 });
const at = fc
  .integer({ min: 0, max: 59 })
  .map((s) => new Date(Date.UTC(2026, 9, 3, 1, 0, s)).toISOString());
const streamText = fc.oneof(
  fc.string({ maxLength: 8 }),
  fc.constant('[{"id":"a","label":"Search","status":"running"}]'),
  fc.constant('[{"label":"no id","status":"done"}]'),
);

const action: fc.Arbitrary<MessageAction> = fc.oneof(
  sendIndex.map(
    (k) => ({ type: "add_pending", message: localSend(k) }) as const,
  ),
  sendIndex.map((k) => {
    const sent = serverMessage(k);
    return {
      type: "ack",
      clientMsgId: `p${k}`,
      id: k,
      createdAt: sent.createdAt,
    } as const;
  }),
  sendIndex.map((k) => ({ type: "fail", clientMsgId: `p${k}` }) as const),
  sendIndex.map((k) => ({ type: "retry", clientMsgId: `p${k}` }) as const),
  id.map((n) => ({ type: "new", message: serverMessage(n) }) as const),
  fc.tuple(id, at).map(
    ([n, updatedAt]) =>
      ({
        type: "updated",
        id: n,
        content: `edit ${updatedAt}`,
        metadata: {},
        updatedAt,
      }) as const,
  ),
  id.map((n) => ({ type: "deleted", id: n }) as const),
  fc
    .array(id, { maxLength: 6 })
    .map(
      (ids) => ({ type: "prepend", messages: ids.map(serverMessage) }) as const,
    ),
  fc
    .tuple(
      fc.array(id, { maxLength: 6 }),
      fc.boolean(),
      fc.array(id, { maxLength: 3 }),
    )
    .map(
      ([ids, hasMore, protectedIds]) =>
        ({
          type: "refresh",
          refresh: pageRefresh(
            "ch1",
            ids.map(serverMessage),
            hasMore,
            protectedIds,
          ),
        }) as const,
    ),
  fc
    .tuple(
      fc.integer({ min: 1, max: 3 }),
      fc.constantFrom("agent", "bob"),
      fc.constantFrom("text", "reasoning", "activity"),
      streamText,
      at,
    )
    .map(
      ([s, senderId, kind, text, time]) =>
        ({
          type: "stream",
          update: { channelId: "ch1", streamId: `s${s}`, senderId, kind, text },
          at: time,
        }) as const,
    ),
  fc.tuple(fc.integer({ min: 1, max: 3 }), fc.constantFrom("agent", "bob")).map(
    ([s, senderId]) =>
      ({
        type: "stream_ended",
        channelId: "ch1",
        streamId: `s${s}`,
        senderId,
      }) as const,
  ),
  fc.constant({ type: "clear_streams" } as const),
  fc.tuple(id, fc.constantFrom("bob", "agent"), at).map(
    ([messageId, userId, time]) =>
      ({
        type: "card_actioned",
        event: {
          channelId: "ch1",
          messageId,
          action: "ok",
          data: {},
          userId,
          at: time,
        },
      }) as const,
  ),
);

/** A real client never queues the same clientMsgId twice. */
function step(state: Message[], next: MessageAction): Message[] {
  if (
    next.type === "add_pending" &&
    state.some((m) => m.clientMsgId === next.message.clientMsgId)
  )
    return state;
  return messageReducer(state, next);
}

function replay(actions: MessageAction[]): Message[] {
  return actions.reduce(step, [] as Message[]);
}

function sendKeys(state: Message[]): string[] {
  return state.map((m) => `${m.senderId}/${m.clientMsgId}`);
}

describe("messageReducer invariants under random event sequences", () => {
  it(
    "keeps ids and per-sender clientMsgIds unique, order stable and tombstones out",
    () => {
      fc.assert(
        fc.property(fc.array(action, { maxLength: 40 }), (actions) => {
          const state = replay(actions);
          const confirmed = state.filter((m) => m.id !== 0);
          expect(new Set(confirmed.map((m) => m.id)).size).toBe(
            confirmed.length,
          );
          expect(new Set(sendKeys(state)).size).toBe(state.length);
          expect(state.slice(0, confirmed.length)).toEqual(confirmed);
          expect(confirmed.map((m) => m.id)).toEqual(
            [...confirmed.map((m) => m.id)].sort((a, b) => a - b),
          );
          expect(state.some((m) => m.isDeleted)).toBe(false);
        }),
        RUNS,
      );
    },
    fuzzTimeout(),
  );

  it(
    "only a Stream's sender can change or end its placeholder",
    () => {
      const owned = {
        channelId: "ch1",
        streamId: "owned",
        senderId: "agent",
      } as const;
      fc.assert(
        fc.property(
          fc.array(action, { maxLength: 30 }),
          fc.constantFrom("text", "reasoning", "activity"),
          streamText,
          (prefix, kind, text) => {
            const opened = messageReducer(replay(prefix), {
              type: "stream",
              update: { ...owned, kind: "text", text: "mine" },
              at: "2026-10-03T02:00:00.000Z",
            });
            const placeholder = opened.find((m) => m.clientMsgId === "owned");
            const intruder = { ...owned, senderId: "bob" };
            const intrusions: MessageAction[] = [
              {
                type: "stream",
                update: { ...intruder, kind, text },
                at: "2026-10-03T02:00:01.000Z",
              },
              { type: "stream_ended", ...intruder },
            ];
            const after = intrusions.reduce(messageReducer, opened);
            expect(after.find((m) => m.clientMsgId === "owned")).toBe(
              placeholder,
            );
          },
        ),
        RUNS,
      );
    },
    fuzzTimeout(),
  );

  it(
    "duplicate deliveries are idempotent",
    () => {
      const repeatable = action.filter((a) =>
        [
          "new",
          "updated",
          "deleted",
          "prepend",
          "refresh",
          "card_actioned",
          "stream_ended",
          "clear_streams",
          "ack",
          "fail",
        ].includes(a.type),
      );
      fc.assert(
        fc.property(
          fc.array(action, { maxLength: 30 }),
          repeatable,
          (prefix, twice) => {
            const once = messageReducer(replay(prefix), twice);
            expect(messageReducer(once, twice)).toEqual(once);
          },
        ),
        RUNS,
      );
    },
    fuzzTimeout(),
  );

  it(
    "the acknowledgement and the server copy of a send commute, and neither marks it edited",
    () => {
      fc.assert(
        fc.property(
          fc.array(action, { maxLength: 30 }),
          sendIndex,
          (prefix, k) => {
            const base = replay(prefix).filter(
              (m) => m.clientMsgId !== `p${k}` && m.id !== k,
            );
            const withSend = messageReducer(base, {
              type: "add_pending",
              message: localSend(k),
            });
            const sent = serverMessage(k);
            const ack: MessageAction = {
              type: "ack",
              clientMsgId: `p${k}`,
              id: k,
              createdAt: sent.createdAt,
            };
            const copy: MessageAction = { type: "new", message: sent };
            const ackFirst = [ack, copy].reduce(messageReducer, withSend);
            const copyFirst = [copy, ack].reduce(messageReducer, withSend);
            expect(ackFirst).toEqual(copyFirst);
            expect(isEdited(ackFirst.find((m) => m.id === k)!)).toBe(false);
          },
        ),
        RUNS,
      );
    },
    fuzzTimeout(),
  );
});
