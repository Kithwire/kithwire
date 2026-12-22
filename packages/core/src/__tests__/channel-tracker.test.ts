import { describe, expect, it } from "vitest";
import { trackChannel } from "../channel/channel-tracker";
import { HttpResponseError } from "../client/http";
import { FakeChatClient, flush, makeMessage } from "../testing";
import type { Channel, Participant } from "../types/channel";

const channelId = "ch1";

const member = (userId: string, metadata = {}): Participant => ({
  userId,
  role: "member",
  metadata,
  joinedAt: "2026-12-01T00:00:00Z",
  isOnline: true,
  presenceKnown: true,
  isAgent: false,
});

const channel = (overrides: Partial<Channel> = {}): Channel => ({
  id: channelId,
  type: "group",
  status: "active",
  metadata: {},
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  participants: [member("me"), member("bot")],
  unreadCount: 0,
  myCapabilities: [],
  ...overrides,
});

function track(client: FakeChatClient) {
  const events: Array<Channel | Error> = [];
  const tracking = trackChannel(client, channelId, "me", {
    onChannel: (next) => events.push(next),
    onError: (error) => events.push(error),
  });
  const latest = () => events[events.length - 1];
  return { events, tracking, latest };
}

describe("trackChannel and participant updates", () => {
  it("follows a participant's changed Agent designation and keeps their presence", async () => {
    const client = new FakeChatClient("me");
    client.answerGetChannel = async () => channel();
    const t = track(client);
    await flush();

    client.emit("participantUpdated", channelId, "bot", "member", {
      ...member("bot", { agent: true }),
      isOnline: false,
      presenceKnown: false,
      isAgent: true,
    });
    const bot = (t.latest() as Channel).participants.find(
      (p) => p.userId === "bot",
    );
    expect(bot).toMatchObject({
      isAgent: true,
      isOnline: true,
      presenceKnown: true,
    });

    client.emit(
      "participantUpdated",
      channelId,
      "bot",
      "member",
      member("bot"),
    );
    expect(
      (t.latest() as Channel).participants.find((p) => p.userId === "bot")
        ?.isAgent,
    ).toBe(false);
  });
});

describe("trackChannel across a lost connection", () => {
  it("loads again when the connection returns after a load that failed on the network", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    client.answerGetChannel = async () => {
      throw new TypeError("fetch failed");
    };
    const t = track(client);
    await flush();
    expect(t.latest()).toBeInstanceOf(TypeError);

    client.answerGetChannel = async () => channel();
    client.emit("connectionState", "reconnecting");
    client.emit("connectionState", "connected");
    await flush();
    expect(t.latest()).toMatchObject({ id: channelId });
  });

  it("does not retry a refusal on reconnect, but loads again when asked", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    let answer: () => Promise<Channel> = async () => {
      throw new HttpResponseError(403, '{"error":"Forbidden"}');
    };
    client.answerGetChannel = () => answer();
    const t = track(client);
    await flush();
    answer = async () => channel();
    client.emit("connectionState", "connected");
    await flush();
    expect(t.events).toHaveLength(1);

    t.tracking.reload();
    await flush();
    expect(t.latest()).toMatchObject({ id: channelId });
  });

  it("loads a snapshot again after it sat through a lost connection", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    let unread = 0;
    client.answerGetChannel = async () => channel({ unreadCount: unread });
    const t = track(client);
    await flush();
    unread = 4;
    client.emit("connectionState", "reconnecting");
    client.emit("connectionState", "connected");
    await flush();
    expect(t.latest()).toMatchObject({ unreadCount: 4 });
  });
});

describe("trackChannel and a snapshot without counts", () => {
  // The client channel routes answer no `last_message` or `unread_count`.
  it("keeps the tracked last message and unread count when a reload after a lost connection answers neither", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    client.answerGetChannel = async () => channel();
    const t = track(client);
    await flush();
    client.emit("message", makeMessage(7, { channelId, senderId: "bot" }));
    client.emit("message", makeMessage(8, { channelId, senderId: "bot" }));
    client.emit("connectionState", "reconnecting");
    client.emit("connectionState", "connected");
    await flush();
    expect(t.latest()).toMatchObject({
      unreadCount: 2,
      lastMessage: { id: 8 },
    });
  });

  it("counts only the messages after the user's read when it stops short of the last message", async () => {
    const client = new FakeChatClient("me");
    client.answerGetChannel = async () => channel();
    const t = track(client);
    await flush();
    for (const id of [7, 8, 9])
      client.emit("message", makeMessage(id, { channelId, senderId: "bot" }));
    client.emit("read", channelId, "me", 8);
    await flush();
    expect(t.latest()).toMatchObject({
      unreadCount: 1,
      lastMessage: { id: 9 },
    });
  });
});

describe("trackChannel and the user's own committed read", () => {
  it("drops the unread count to zero when the read covers the last message", async () => {
    const client = new FakeChatClient("me");
    client.answerGetChannel = async () =>
      channel({
        unreadCount: 2,
        lastMessage: makeMessage(9, { senderId: "bot" }),
      });
    const t = track(client);
    await flush();
    const loads = client.sent.filter((s) => s.type === "get.channel").length;

    client.emit("read", channelId, "me", 9);
    expect(t.latest()).toMatchObject({ unreadCount: 0 });
    expect(client.sent.filter((s) => s.type === "get.channel")).toHaveLength(
      loads,
    );
  });

  it("ignores another member's read", async () => {
    const client = new FakeChatClient("me");
    client.answerGetChannel = async () =>
      channel({
        unreadCount: 2,
        lastMessage: makeMessage(9, { senderId: "bot" }),
      });
    const t = track(client);
    await flush();
    client.emit("read", channelId, "bot", 9);
    await flush();
    expect(t.latest()).toMatchObject({ unreadCount: 2 });
  });
});

describe("trackChannel and a definitive refusal", () => {
  it("reports a refused reload as taking the channel away, and stops updating it", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    let answer: () => Promise<Channel> = async () => channel();
    client.answerGetChannel = () => answer();
    const refusals: boolean[] = [];
    const events: Channel[] = [];
    trackChannel(client, channelId, "me", {
      onChannel: (next) => events.push(next),
      onError: (_error, refused) => refusals.push(refused),
    });
    await flush();
    answer = async () => {
      throw new HttpResponseError(403, '{"error":"Forbidden"}');
    };
    client.emit("connectionState", "reconnecting");
    client.emit("connectionState", "connected");
    await flush();
    expect(refusals).toEqual([true]);
    client.emit("message", makeMessage(12, { channelId, senderId: "bot" }));
    expect(events).toHaveLength(1);
  });
});

describe("trackChannel and a fully read conversation", () => {
  const incoming = (id: number) =>
    makeMessage(id, { channelId, senderId: "bot" });

  it("drops the badge for a covering read that arrives during a reload", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    let release: (() => void) | undefined;
    client.answerGetChannel = () =>
      release === undefined
        ? Promise.resolve(channel())
        : new Promise((resolve) => {
            release = () => resolve(channel());
          });
    const t = track(client);
    await flush();
    client.emit("message", incoming(5));
    release = () => {};
    client.emit("connectionState", "reconnecting");
    client.emit("connectionState", "connected");
    client.emit("read", channelId, "me", 5);
    release();
    await flush();
    expect(t.latest()).toMatchObject({ unreadCount: 0 });
  });

  it("does not count a message the user's read already covers when it arrives late", async () => {
    const client = new FakeChatClient("me");
    client.answerGetChannel = async () => channel();
    const t = track(client);
    await flush();
    client.emit("read", channelId, "me", 9);
    client.emit("message", incoming(9));
    expect(t.latest()).toMatchObject({ unreadCount: 0 });
  });

  it("takes a read another device made while this client was offline from the stored receipts", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    client.answerGetChannel = async () => channel();
    let stored: Array<{ userId: string; lastReadMsgId: number }> = [];
    client.answerReadReceipts = async () => stored;
    const t = track(client);
    await flush();
    client.emit("message", incoming(6));
    client.emit("message", incoming(7));
    client.emit("connectionState", "reconnecting");
    stored = [{ userId: "me", lastReadMsgId: 7 }];
    client.emit("connectionState", "connected");
    await flush();
    expect(t.latest()).toMatchObject({ unreadCount: 0 });
  });

  it("drops the badge when the user's read covers every incoming message before their own newer one", async () => {
    const client = new FakeChatClient("me");
    client.answerGetChannel = async () => channel();
    const t = track(client);
    await flush();
    client.emit("message", incoming(4));
    client.emit("message", makeMessage(5, { channelId, senderId: "me" }));
    client.emit("read", channelId, "me", 4);
    expect(t.latest()).toMatchObject({
      unreadCount: 0,
      lastMessage: { id: 5 },
    });
  });
});
