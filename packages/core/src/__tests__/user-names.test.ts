import { describe, expect, it } from "vitest";
import {
  carriedSenderName,
  createUserNames,
  otherUserName,
  userDisplayName,
} from "../names/user-names";
import { FakeChatClient, makeMessage } from "../testing";
import type { Participant } from "../types/channel";

const from = (userId: string, nickname: string, id = 1) =>
  makeMessage(id, { senderId: userId, sender: { userId, nickname } });

function open() {
  const client = new FakeChatClient();
  const names = createUserNames(client);
  let changes = 0;
  const stop = names.subscribe(() => {
    changes += 1;
  });
  return {
    client,
    names,
    stop,
    changes: () => changes,
    known: () => Object.fromEntries(names.getSnapshot()),
  };
}

describe("carriedSenderName", () => {
  it("answers the nickname the gateway attached to the message", () => {
    expect(carriedSenderName(from("u2", "Bob"))).toBe("Bob");
  });

  it.each([
    ["no profile", makeMessage(1, { senderId: "u2" })],
    ["the user id standing in for a missing nickname", from("u2", "u2")],
    ["a blank nickname", from("u2", "   ")],
    [
      "a profile of somebody else",
      makeMessage(1, {
        senderId: "u2",
        sender: { userId: "u3", nickname: "Carol" },
      }),
    ],
  ])("answers nothing for %s", (_case, message) => {
    expect(carriedSenderName(message)).toBeUndefined();
  });
});

describe("userDisplayName", () => {
  const learned = new Map([["u2", "Bob"]]);

  it("prefers the host's name, then the learned one, and never answers the id", () => {
    expect(userDisplayName("u2", learned, () => "Robert Lee")).toBe(
      "Robert Lee",
    );
    expect(userDisplayName("u2", learned, () => undefined)).toBe("Bob");
    expect(userDisplayName("u2", learned, () => null)).toBe("Bob");
    expect(userDisplayName("u2", learned, () => "  ")).toBe("Bob");
    expect(userDisplayName("u2", learned)).toBe("Bob");
    expect(userDisplayName("u9", learned)).toBeUndefined();
  });

  it("answers the name an item carries only when no profile was learned, never over a cleared one", () => {
    const cleared = new Map<string, string | null>([["u2", null]]);
    expect(userDisplayName("u9", learned, undefined, "Carol")).toBe("Carol");
    expect(userDisplayName("u2", learned, undefined, "Robert")).toBe("Bob");
    expect(userDisplayName("u2", cleared, undefined, "Bob")).toBeUndefined();
    expect(userDisplayName("u2", cleared, () => "Robert Lee", "Bob")).toBe(
      "Robert Lee",
    );
  });
});

describe("createUserNames", () => {
  it("learns a sender's name from a delivered message and from a refreshed page", () => {
    const c = open();
    c.client.emit("message", from("u2", "Bob"));
    c.client.emit("messagesRefreshed", {
      channelId: "ch1",
      messages: [from("u3", "Carol", 2), makeMessage(3, { senderId: "u4" })],
      hasMore: false,
      protectedIds: [],
      deletedIds: [],
      updates: [],
      cardActions: [],
    });
    expect(c.known()).toEqual({ u2: "Bob", u3: "Carol" });
  });

  it("follows a changed nickname and stays quiet when nothing changed", () => {
    const c = open();
    c.client.emit("message", from("u2", "Bob"));
    const first = c.names.getSnapshot();
    c.client.emit("message", from("u2", "Bob", 2));
    expect(c.names.getSnapshot()).toBe(first);
    expect(c.changes()).toBe(1);
    c.client.emit("message", from("u2", "Robert", 3));
    expect(c.known()).toEqual({ u2: "Robert" });
    expect(c.changes()).toBe(2);
  });

  it("never learns a user id as a name", () => {
    const c = open();
    c.client.emit("message", from("user-7f3a", "user-7f3a"));
    expect(c.known()).toEqual({ "user-7f3a": null });
  });

  it("forgets one identity's names when the client ends it", () => {
    const c = open();
    c.client.emit("message", from("u2", "Bob"));
    c.client.emit("identityReset", "switched");
    expect(c.known()).toEqual({});
  });

  it("stops listening, and keeps nothing, once nobody observes it", () => {
    const c = open();
    c.client.emit("message", from("u2", "Bob"));
    c.stop();
    expect(c.client.subscribers("message")).toBe(0);
    expect(c.client.subscribers("identityReset")).toBe(0);
    expect(c.known()).toEqual({});
  });
});

describe("createUserNames and profiles that change", () => {
  it("records a name as cleared once a newer profile has no usable nickname, and keeps it without a profile", () => {
    const c = open();
    c.client.emit("message", from("u2", "Bob"));
    c.client.emit("message", makeMessage(2, { senderId: "u2" }));
    expect(c.known()).toEqual({ u2: "Bob" });
    c.client.emit("message", from("u2", "u2", 3));
    expect(c.known()).toEqual({ u2: null });
    c.client.emit("message", from("u2", "Bob", 4));
    c.client.emit("message", from("u2", "  ", 5));
    expect(c.known()).toEqual({ u2: null });
  });

  it("learns the participants' names from a loaded channel", async () => {
    const c = open();
    c.client.answerGetChannel = async (id) => ({
      id,
      type: "group",
      status: "active",
      metadata: {},
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
      participants: [
        participant("u2", "Bob"),
        participant("u3", "u3"),
        participant("u4"),
      ],
      unreadCount: 0,
      myCapabilities: [],
    });
    c.client.emit("message", from("u4", "Dan"));
    c.client.emit("message", from("u3", "Carol", 2));
    await c.client.getChannel("ch1");
    expect(c.known()).toEqual({ u2: "Bob", u3: null, u4: "Dan" });
  });
});

function participant(userId: string, nickname?: string): Participant {
  return {
    userId,
    role: "member",
    metadata: {},
    joinedAt: "2026-12-01T00:00:00Z",
    isOnline: false,
    isAgent: false,
    ...(nickname === undefined ? {} : { nickname }),
  };
}

describe("otherUserName", () => {
  const distinct = (name: string) => `${name} (another participant)`;
  it("sets apart a name that reads as the user's own label", () => {
    expect(otherUserName("You", "You", distinct)).toBe(
      "You (another participant)",
    );
    expect(otherUserName(" you ", "You", distinct)).toBe(
      " you  (another participant)",
    );
    expect(otherUserName("Yousef", "You", distinct)).toBe("Yousef");
  });
});
