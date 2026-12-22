import { describe, it, expect } from "vitest";
import { calcMessageGrouping, isSameLocalDay } from "../utils/message-grouping";
import type { Message } from "../types/message";

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "ch-1",
    senderId: "user-1",
    type: "text",
    content: "hello",
    metadata: {},
    clientMsgId: "cmsg-1",
    isDeleted: false,
    createdAt: "2026-04-09T10:00:00Z",
    updatedAt: "2026-04-09T10:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

describe("calcMessageGrouping", () => {
  it("groups messages from same sender within 1 minute", () => {
    const prev = makeMessage({
      senderId: "user-1",
      createdAt: "2026-04-09T10:00:00Z",
    });
    const curr = makeMessage({
      senderId: "user-1",
      createdAt: "2026-04-09T10:00:30Z",
    });
    const next = makeMessage({
      senderId: "user-1",
      createdAt: "2026-04-09T10:00:45Z",
    });

    const result = calcMessageGrouping(true, curr, prev, next);
    expect(result.groupWithPrev).toBe(true);
    expect(result.groupWithNext).toBe(true);
  });

  it("does not group messages from different senders", () => {
    const prev = makeMessage({
      senderId: "user-2",
      createdAt: "2026-04-09T10:00:00Z",
    });
    const curr = makeMessage({
      senderId: "user-1",
      createdAt: "2026-04-09T10:00:30Z",
    });

    const result = calcMessageGrouping(true, curr, prev, undefined);
    expect(result.groupWithPrev).toBe(false);
  });

  it("does not group messages five minutes apart", () => {
    const prev = makeMessage({ createdAt: "2026-04-09T10:00:00Z" });
    const curr = makeMessage({ createdAt: "2026-04-09T10:05:00Z" });

    const result = calcMessageGrouping(true, curr, prev, undefined);
    expect(result.groupWithPrev).toBe(false);
  });

  it("does not group system messages", () => {
    const prev = makeMessage({ type: "system" });
    const curr = makeMessage({ type: "text" });

    const result = calcMessageGrouping(true, curr, prev, undefined);
    expect(result.groupWithPrev).toBe(false);
  });

  it("returns false for both when disabled", () => {
    const prev = makeMessage();
    const curr = makeMessage();

    const result = calcMessageGrouping(false, curr, prev, undefined);
    expect(result.groupWithPrev).toBe(false);
    expect(result.groupWithNext).toBe(false);
  });

  it("handles undefined prev/next", () => {
    const curr = makeMessage();
    const result = calcMessageGrouping(true, curr, undefined, undefined);
    expect(result.groupWithPrev).toBe(false);
    expect(result.groupWithNext).toBe(false);
  });
});

for (const [label, patch] of Object.entries({
  deleted: { isDeleted: true },
  failed: { sendingStatus: "failed" },
  pending: { sendingStatus: "pending" },
  reply: { parentId: 42 },
})) {
  it(`keeps ${label} messages outside groups`, () => {
    const earlier = makeMessage();
    const later = makeMessage({
      ...patch,
      createdAt: "2026-04-09T10:02:00Z",
    } as Partial<Message>);
    expect(
      calcMessageGrouping(true, later, earlier, undefined).groupWithPrev,
    ).toBe(false);
    expect(
      calcMessageGrouping(true, earlier, undefined, later).groupWithNext,
    ).toBe(false);
  });
}
it("groups through four minutes but never across local midnight or backwards", () => {
  const earlier = makeMessage({
    createdAt: new Date(2026, 3, 9, 23, 58).toISOString(),
  });
  const nextDay = makeMessage({
    createdAt: new Date(2026, 3, 10, 0, 1).toISOString(),
  });
  expect(
    calcMessageGrouping(true, nextDay, earlier, undefined).groupWithPrev,
  ).toBe(false);
  const first = makeMessage();
  const last = makeMessage({ createdAt: "2026-04-09T10:04:59Z" });
  expect(calcMessageGrouping(true, first, undefined, last).groupWithNext).toBe(
    true,
  );
  expect(calcMessageGrouping(true, last, undefined, first).groupWithNext).toBe(
    false,
  );
});

describe("isSameLocalDay", () => {
  it("treats instants on one local calendar day as the same day", () => {
    const morning = new Date(2026, 3, 9, 0, 0, 30).toISOString();
    const night = new Date(2026, 3, 9, 23, 59, 30).toISOString();
    expect(isSameLocalDay(morning, night)).toBe(true);
  });

  it("splits instants one minute apart across local midnight", () => {
    const before = new Date(2026, 3, 8, 23, 59, 30).toISOString();
    const after = new Date(2026, 3, 9, 0, 0, 30).toISOString();
    expect(isSameLocalDay(before, after)).toBe(false);
  });

  it("never matches invalid timestamps", () => {
    expect(isSameLocalDay("not a date", "not a date")).toBe(false);
  });

  it("matches the day rule used by calcMessageGrouping", () => {
    const prev = makeMessage({
      createdAt: new Date(2026, 3, 8, 23, 58).toISOString(),
    });
    const curr = makeMessage({
      createdAt: new Date(2026, 3, 9, 0, 1).toISOString(),
    });
    expect(isSameLocalDay(prev.createdAt, curr.createdAt)).toBe(false);
    expect(calcMessageGrouping(true, curr, prev, undefined).groupWithPrev).toBe(
      false,
    );
  });
});

describe("grouping in a given time zone", () => {
  const late = "2026-09-19T23:58:00.000Z";
  const early = "2026-09-20T00:01:00.000Z";

  it("compares calendar days in that zone", () => {
    expect(isSameLocalDay(late, early, "UTC")).toBe(false);
    expect(isSameLocalDay(late, early, "Asia/Kolkata")).toBe(true);
  });
});
