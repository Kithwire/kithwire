import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isVisibleTo } from "../cards/visibility";
import { orderMessages } from "../collection/message-order";
import { fuzzParameters, fuzzTimeout, makeMessage } from "../testing";
import { buildTimeline, type TimelineItem } from "../timeline/message-timeline";
import type { Message } from "../types/message";
import { isSameLocalDay } from "../utils/message-grouping";

const ZONES = ["UTC", "Asia/Kolkata", "America/Los_Angeles", "Pacific/Chatham"];
const createdAt = fc.oneof(
  fc
    .integer({ min: 0, max: 3 * 24 * 60 })
    .map((minutes) =>
      new Date(Date.UTC(2026, 9, 3) + minutes * 60_000).toISOString(),
    ),
  fc.constantFrom("not a date", "", "2026-13-45T99:00:00Z"),
);
const visibleTo = fc.oneof(
  fc.constant(undefined),
  fc.array(fc.constantFrom("me", "bob"), { maxLength: 2 }),
  fc.jsonValue({ maxDepth: 1 }),
);

/** A list as the reducer keeps it: unique ids and clientMsgIds, ordered. */
const messages = fc
  .array(
    fc.record({
      pending: fc.boolean(),
      senderId: fc.constantFrom("me", "bob"),
      type: fc.constantFrom("text", "file", "system", "custom" as const),
      createdAt,
      parentId: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
      visibleTo,
    }),
    { maxLength: 12 },
  )
  .map((rows) =>
    orderMessages(
      rows.map((row, index): Message => {
        const base = makeMessage(row.pending ? 0 : index + 1, {
          senderId: row.senderId,
          type: row.type,
          createdAt: row.createdAt,
          updatedAt: row.createdAt,
          parentId: row.parentId,
          clientMsgId: `c${index}`,
          sendingStatus: row.pending ? "pending" : "sent",
        });
        return row.visibleTo === undefined
          ? base
          : { ...base, metadata: { visible_to: row.visibleTo } };
      }),
    ),
  );
const options = fc.record({
  currentUserId: fc.constantFrom("me", "bob", undefined),
  grouping: fc.boolean(),
  timeZone: fc.constantFrom(...ZONES),
});

type MessageItem = Extract<TimelineItem, { kind: "message" }>;
const isMessage = (item: TimelineItem): item is MessageItem =>
  item.kind === "message";

describe("buildTimeline", () => {
  it(
    "renders exactly the visible messages, in order, under unique keys",
    () => {
      fc.assert(
        fc.property(messages, options, (list, opts) => {
          const items = buildTimeline(list, opts);
          const keys = items.map((item) => item.key);
          expect(new Set(keys).size).toBe(keys.length);
          expect(items.filter(isMessage).map((item) => item.message)).toEqual(
            list.filter((m) => isVisibleTo(m, opts.currentUserId)),
          );
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "separates exactly where the calendar day changes in the chosen zone",
    () => {
      fc.assert(
        fc.property(messages, options, (list, opts) => {
          const items = buildTimeline(list, opts);
          let lastDated: string | undefined;
          items.forEach((item, index) => {
            if (!isMessage(item)) return;
            const dated = !Number.isNaN(Date.parse(item.message.createdAt));
            const separated = items[index - 1]?.kind === "separator";
            if (!dated) expect(separated).toBe(false);
            else {
              expect(separated).toBe(
                lastDated === undefined ||
                  !isSameLocalDay(
                    lastDated,
                    item.message.createdAt,
                    opts.timeZone,
                  ),
              );
              lastDated = item.message.createdAt;
            }
          });
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "never groups across a separator, and neighbours agree on their grouping",
    () => {
      fc.assert(
        fc.property(messages, options, (list, opts) => {
          const items = buildTimeline(list, opts);
          const rows = items.filter(isMessage);
          // A grouped side always faces a row, never a separator.
          items.forEach((item, index) => {
            if (!isMessage(item)) return;
            if (item.groupWithPrev)
              expect(items[index - 1]?.kind).toBe("message");
            if (item.groupWithNext)
              expect(items[index + 1]?.kind).toBe("message");
          });
          rows.slice(1).forEach((row, index) => {
            expect(row.groupWithPrev).toBe(rows[index]!.groupWithNext);
          });
          if (!opts.grouping)
            expect(rows.some((row) => row.groupWithPrev)).toBe(false);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});
