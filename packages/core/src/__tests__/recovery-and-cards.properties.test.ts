import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { getCardActions } from "../client/normalize";
import { reconcileRecoveryMessages } from "../client/reconcile-recovery";
import { appendCardAction } from "../collection/card-actions";
import { orderMessages } from "../collection/message-order";
import type { CardActionEvent } from "../types/card";
import type { Message, MessagesRefresh } from "../types/message";
import { fuzzParameters, fuzzTimeout, makeMessage } from "../testing";

const CHANNEL = "ch";
const OTHER = "other";

/** The server's copy of message `id`: fixed sender and clientMsgId per id. */
function stored(id: number, channelId = CHANNEL): Message {
  return makeMessage(id, {
    channelId,
    senderId: id % 2 ? "me" : "bob",
    clientMsgId: `${channelId}-${id}`,
    content: `stored ${id}`,
  });
}

const ids = (max: number) =>
  fc.uniqueArray(fc.integer({ min: 1, max }), { maxLength: 12 });
const at = fc.integer({ min: 0, max: 9 }).map((s) => `2026-10-05T00:00:0${s}Z`);
const cardEvent = (messageId: number, userId: string, when: string) => ({
  channelId: CHANNEL,
  messageId,
  action: "approve",
  data: {},
  userId,
  at: when,
});

/** An ordered list as the reducer keeps it, with another channel's rows mixed in. */
const current = fc
  .record({
    known: ids(30),
    pending: fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { maxLength: 3 }),
    other: ids(5),
    edited: fc.boolean(),
  })
  .map(({ known, pending, other, edited }) =>
    orderMessages([
      ...other.map((id) => stored(id, OTHER)),
      ...known.map((id) =>
        edited ? { ...stored(id), content: `live ${id}` } : stored(id),
      ),
      // A local send of a message the server may or may not have stored yet.
      ...pending
        .filter((id) => id % 2 === 1 && !known.includes(id))
        .map((id) => ({
          ...stored(id),
          id: 0,
          sendingStatus: "pending" as const,
        })),
    ]),
  );

const refresh: fc.Arbitrary<MessagesRefresh> = fc
  .record({
    page: ids(30),
    hasMore: fc.boolean(),
    protectedIds: ids(30),
    deletedIds: ids(30),
    updated: ids(30),
    carded: fc.array(
      fc.tuple(fc.integer({ min: 1, max: 30 }), fc.constantFrom("a", "b"), at),
      { maxLength: 4 },
    ),
  })
  .map(({ page, hasMore, protectedIds, deletedIds, updated, carded }) => ({
    channelId: CHANNEL,
    messages: [...page].sort((a, b) => a - b).map((id) => stored(id)),
    hasMore,
    protectedIds,
    deletedIds,
    updates: updated.map((id) => ({
      id,
      channelId: CHANNEL,
      content: `update ${id}`,
      metadata: {},
      updatedAt: "2026-10-05T00:01:00Z",
    })),
    cardActions: carded.map(([id, user, when]) => cardEvent(id, user, when)),
  }));

const inChannel = (messages: Message[], channelId = CHANNEL) =>
  messages.filter((message) => message.channelId === channelId);

describe("reconcileRecoveryMessages", () => {
  it(
    "is idempotent",
    () => {
      fc.assert(
        fc.property(current, refresh, (messages, page) => {
          const once = reconcileRecoveryMessages(messages, page);
          expect(reconcileRecoveryMessages(once, page)).toEqual(once);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "drops deleted ids, keeps protected rows and the page, and leaves other channels alone",
    () => {
      fc.assert(
        fc.property(current, refresh, (messages, page) => {
          const next = reconcileRecoveryMessages(messages, page);
          const nextIds = inChannel(next).map((message) => message.id);
          const kept = (id: number) => !page.deletedIds.includes(id);
          const mustStay = [
            ...inChannel(messages)
              .map((message) => message.id)
              .filter((id) => page.protectedIds.includes(id)),
            ...page.messages.map((message) => message.id),
          ].filter(kept);
          expect(nextIds.filter((id) => !kept(id))).toEqual([]);
          expect(nextIds).toEqual(expect.arrayContaining(mustStay));
          expect(inChannel(next, OTHER)).toEqual(inChannel(messages, OTHER));
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "keeps one entry per id and per clientMsgId, confirmed rows ascending",
    () => {
      fc.assert(
        fc.property(current, refresh, (messages, page) => {
          const rows = inChannel(reconcileRecoveryMessages(messages, page));
          const confirmed = rows
            .filter((row) => row.id !== 0)
            .map((row) => row.id);
          expect(new Set(confirmed).size).toBe(confirmed.length);
          expect([...confirmed].sort((a, b) => a - b)).toEqual(confirmed);
          const clientIds = rows.map((row) => row.clientMsgId);
          expect(new Set(clientIds).size).toBe(clientIds.length);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});

const metadata = fc.dictionary(
  fc.string({ maxLength: 6 }).filter((key) => key !== "_actions"),
  fc.jsonValue({ maxDepth: 2 }),
  { maxKeys: 3 },
);
const existingActions = fc.oneof(
  fc.constant(undefined),
  fc.jsonValue({ maxDepth: 2 }),
  fc.array(
    fc.oneof(
      fc.record({
        user_id: fc.constantFrom("a", "b"),
        action: fc.string({ maxLength: 4 }),
        data: fc.dictionary(fc.string({ maxLength: 3 }), fc.integer()),
        at,
      }),
      fc.jsonValue({ maxDepth: 1 }),
    ),
    { maxLength: 4 },
  ),
);
const event: fc.Arbitrary<CardActionEvent> = fc
  .tuple(fc.constantFrom("a", "b"), at, fc.string({ maxLength: 4 }))
  .map(([userId, when, action]) => ({
    ...cardEvent(1, userId, when),
    action,
  }));

const card = fc.tuple(metadata, existingActions).map(([meta, actions]) =>
  makeMessage(1, {
    type: "custom",
    metadata: actions === undefined ? meta : { ...meta, _actions: actions },
  }),
);

describe("appendCardAction and getCardActions", () => {
  it(
    "records each (user, at) once, grows by at most one and keeps other metadata",
    () => {
      fc.assert(
        fc.property(card, event, (message, answer) => {
          const before = getCardActions(message);
          const once = appendCardAction(message, answer) ?? message;
          const twice = appendCardAction(once, answer) ?? once;
          expect(twice).toEqual(once);
          const after = getCardActions(once);
          expect(after.length - before.length).toBeLessThanOrEqual(1);
          const sameAnswer = (records: typeof after) =>
            records.filter(
              (record) =>
                record.userId === answer.userId && record.at === answer.at,
            ).length;
          // Recorded afterwards; never added again (earlier data may repeat it).
          expect(sameAnswer(after)).toBe(Math.max(1, sameAnswer(before)));
          const { _actions: _, ...rest } = once.metadata;
          const { _actions: __, ...restBefore } = message.metadata;
          expect(rest).toEqual(restBefore);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "reads only well-formed records, whatever _actions holds",
    () => {
      fc.assert(
        fc.property(card, (message) => {
          for (const record of getCardActions(message)) {
            expect(typeof record.userId).toBe("string");
            expect(typeof record.action).toBe("string");
            expect(typeof record.at).toBe("string");
            expect(typeof record.data).toBe("object");
          }
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});
