import { describe, expect, it } from "vitest";
import { buildTimeline, type TimelineItem } from "../timeline/message-timeline";
import type { Message } from "../types/message";

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "ch-1",
    senderId: "u1",
    type: "text",
    content: "hi",
    metadata: {},
    clientMsgId: "c1",
    isDeleted: false,
    createdAt: "2026-04-09T10:00:00Z",
    updatedAt: "2026-04-09T10:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

const keys = (items: TimelineItem[]) => items.map((item) => item.key);

describe("buildTimeline", () => {
  it("puts a separator before the first message of each day", () => {
    const items = buildTimeline(
      [
        makeMessage({ id: 1, clientMsgId: "a" }),
        makeMessage({ id: 2, clientMsgId: "b" }),
        makeMessage({
          id: 3,
          clientMsgId: "c",
          createdAt: "2026-04-11T10:00:00Z",
        }),
      ],
      { currentUserId: "u1" },
    );
    expect(keys(items)).toEqual([
      "day-u1:a",
      "u1:a",
      "u1:b",
      "day-u1:c",
      "u1:c",
    ]);
  });

  it("keeps keys unique when days repeat out of order", () => {
    const items = buildTimeline(
      [
        makeMessage({ clientMsgId: "a", createdAt: "2026-04-09T10:00:00Z" }),
        makeMessage({ clientMsgId: "b", createdAt: "2026-04-11T10:00:00Z" }),
        makeMessage({ clientMsgId: "c", createdAt: "2026-04-09T11:00:00Z" }),
      ],
      { currentUserId: "u1" },
    );
    expect(new Set(keys(items)).size).toBe(items.length);
  });

  it("keys a foreign message apart from a placeholder sharing its clientMsgId", () => {
    const items = buildTimeline(
      [
        makeMessage({ id: 0, clientMsgId: "s", senderId: "agent" }),
        makeMessage({ id: 9, clientMsgId: "s", senderId: "u2" }),
      ],
      { currentUserId: "u1" },
    );
    expect(new Set(keys(items)).size).toBe(items.length);
  });

  it("gives a message without a valid date no separator", () => {
    const items = buildTimeline(
      [makeMessage({ clientMsgId: "a", createdAt: "not a date" })],
      { currentUserId: "u1" },
    );
    expect(keys(items)).toEqual(["u1:a"]);
  });

  it("drops hidden messages before grouping and marks own and agent senders", () => {
    const items = buildTimeline(
      [
        makeMessage({ clientMsgId: "a", senderId: "agent" }),
        makeMessage({
          clientMsgId: "hidden",
          senderId: "agent",
          metadata: { visible_to: ["someone-else"] },
        }),
        makeMessage({ clientMsgId: "b", senderId: "agent" }),
        makeMessage({ clientMsgId: "c", senderId: "u1" }),
      ],
      { currentUserId: "u1", agentIds: new Set(["agent"]) },
    );
    const messages = items.filter((item) => item.kind === "message");
    expect(
      messages.map((item) => [item.key, item.isOwn, item.senderIsAgent]),
    ).toEqual([
      ["agent:a", false, true],
      ["agent:b", false, true],
      ["u1:c", true, false],
    ]);
    expect(messages[0]).toMatchObject({ groupWithNext: true });
  });
});
