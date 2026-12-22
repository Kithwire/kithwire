import { describe, expect, it } from "vitest";
import {
  markDeleted,
  mergePages,
  olderCursor,
  toDisplayMessage,
} from "@/features/conversation/history";
import {
  draftFromPolicy,
  policyFromDraft,
  toggle,
} from "@/features/application/policy-draft";
import { withContentRead, withRole } from "@/features/operators/role-grants";
import { message } from "./helpers/fixtures";

describe("Conversation history", () => {
  it("merges pages into one ascending history without duplicates", () => {
    const merged = mergePages([
      { messages: [message(12, "c"), message(11, "b")], has_more: true },
      { messages: [message(11, "b"), message(3, "a")], has_more: false },
    ]);
    expect(merged.map((item) => item.message?.content)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("pages back from the oldest Message, and stops at the beginning", () => {
    expect(
      olderCursor({
        messages: [message(40, "x"), message(31, "y")],
        has_more: true,
      }),
    ).toBe("31");
    expect(
      olderCursor({ messages: [message(5, "x")], has_more: false }),
    ).toBeUndefined();
    expect(olderCursor({ messages: [], has_more: true })).toBeUndefined();
  });

  it("shows an Operator a visible_to Message and who it is visible to", () => {
    const item = toDisplayMessage(
      message(1, "Only for Ann", {
        metadata: { visible_to: ["ann"], tone: "x" },
      }),
    );
    expect(item.visibleTo).toEqual(["ann"]);
    expect(item.message?.metadata).toEqual({ tone: "x" });
  });

  it("keeps a row the SDK cannot normalize, without its SDK Message", () => {
    const item = toDisplayMessage({
      ...message(1, "?"),
      type: "poll" as never,
    });
    expect(item.message).toBeNull();
    expect(item.wire.content).toBe("?");
  });

  it("marks one Message deleted and leaves the others", () => {
    const [page] = markDeleted(
      [{ messages: [message(1, "a"), message(2, "b")], has_more: false }],
      "2",
    );
    expect(page?.messages.map((m) => [m.id, m.is_deleted, m.content])).toEqual([
      [1, false, "a"],
      [2, true, ""],
    ]);
  });
});

describe("Policy draft", () => {
  it("round-trips a policy and keeps lists in catalog order", () => {
    const draft = toggle(
      toggle(
        draftFromPolicy({
          preset: "collaborative",
          deny: { member: ["member.leave"] },
        }),
        "allow",
        "admin",
        "member.add",
      ),
      "allow",
      "admin",
      "channel.read",
    );
    expect(policyFromDraft(draft)).toEqual({
      preset: "collaborative",
      allow: { member: [], admin: ["channel.read", "member.add"] },
      deny: { member: ["member.leave"], admin: [] },
    });
  });
});

describe("Operator role grants", () => {
  it("sets, changes and removes one Application's role, keeping Content read", () => {
    const granted = withContentRead(
      withRole([], "sure", "viewer"),
      "sure",
      true,
    );
    expect(withRole(granted, "sure", "manager")).toEqual([
      { application_id: "sure", role: "manager", content_read: true },
    ]);
    expect(withRole(granted, "sure", undefined)).toEqual([]);
  });
});
