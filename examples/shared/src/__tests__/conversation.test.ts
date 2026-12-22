import { describe, expect, it } from "vitest";
import { composedMessage, typingLabel } from "../conversation";

describe("composedMessage", () => {
  it("sends plain text as text", () => {
    expect(composedMessage("hi", "alice")).toEqual({ content: "hi" });
  });

  it("hints that an /action-for card is rendered for its sender only", () => {
    expect(composedMessage("/action-for", "alice").metadata).toMatchObject({
      visible_to: ["alice"],
    });
    expect(composedMessage("/action", "alice").metadata).not.toHaveProperty(
      "visible_to",
    );
  });
});

describe("typingLabel", () => {
  const name = (id: string) => id.toUpperCase();
  it("names everyone typing except the current user", () => {
    expect(typingLabel(["alice"], "alice", name)).toBe("");
    expect(typingLabel(["bob"], "alice", name)).toBe("BOB is typing…");
    expect(typingLabel(["bob", "eve", "alice"], "alice", name)).toBe(
      "BOB, EVE are typing…",
    );
  });
});
