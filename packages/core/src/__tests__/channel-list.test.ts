import { describe, expect, it, vi } from "vitest";
import fixtures from "../../conformance/fixtures.json";
import {
  channelListReducer,
  type ChannelListAction,
  formatChannelUnreadBadge,
  formatUnreadTotalBadge,
  resolveChannelTitle,
} from "../channel/channel-list-reducer";
import {
  createChannelListController,
  createUnreadSummaryController,
} from "../channel/channel-list-controller";
import { AuthError } from "../client/auth-error";
import { InvalidPayloadError, RequestCancelledError } from "../client/errors";
import { HttpResponseError } from "../client/http";
import {
  normalizeChannelListPage,
  normalizeChannelSummary,
  normalizeUnreadSummary,
} from "../client/normalize";
import { deferred, FakeChatClient, flush, makeMessage } from "../testing";
import type { ChannelSummary } from "../types/channel";

const makeSummary = (
  id: string,
  overrides: Partial<ChannelSummary> = {},
): ChannelSummary => ({
  id,
  type: "direct",
  status: "active",
  participants: [
    {
      userId: "bob",
      role: "member",
      metadata: {},
      joinedAt: "2026-09-19T00:00:00.000Z",
      isOnline: false,
      presenceKnown: false,
      isAgent: false,
      nickname: "Bob",
    },
  ],
  participantCount: 2,
  metadata: {},
  createdAt: "2026-09-19T00:00:00.000Z",
  updatedAt: "2026-09-19T00:00:00.000Z",
  lastActivityAt: "2026-09-19T00:01:00.000Z",
  unreadCount: 0,
  unreadCountCapped: false,
  myCapabilities: ["channel.read", "channel.list", "message.send"],
  ...overrides,
});

describe("channel list normalization", () => {
  it("normalizes a wire channel summary page and unread summary", () => {
    const page = normalizeChannelListPage({
      channels: [
        {
          id: "c-1",
          type: "direct",
          status: "active",
          metadata: { title: "Support" },
          created_at: "2026-09-19T00:00:00.000Z",
          updated_at: "2026-09-19T00:00:00.000Z",
          participants: [
            {
              user_id: "bob",
              role: "member",
              metadata: {},
              joined_at: "2026-09-19T00:00:00.000Z",
              left_at: null,
              nickname: "Bob",
              profile_url: "https://cdn.example/bob.png",
            },
          ],
          participant_count: 12,
          my_capabilities: ["channel.read", "channel.list"],
          last_activity_at: "2026-09-19T00:05:00.000Z",
          last_message: {
            id: 42,
            channel_id: "c-1",
            sender_id: "bob",
            type: "file",
            content: null,
            metadata: {},
            custom_type: null,
            client_msg_id: "11111111-1111-4111-8111-111111111111",
            parent_id: null,
            is_deleted: false,
            created_at: "2026-09-19T00:05:00.000Z",
            updated_at: "2026-09-19T00:05:00.000Z",
            sender: { userId: "bob", nickname: "Bob" },
            attachments: [
              {
                id: 7,
                storage_key: "k",
                file_name: "invoice.pdf",
                mime_type: "application/pdf",
                file_size: 1024,
                thumbnail_key: null,
              },
            ],
          },
          last_read_msg_id: 40,
          unread_count: 99,
          unread_count_capped: true,
        },
      ],
      next_cursor: "abc123",
    });

    expect(page.nextCursor).toBe("abc123");
    expect(page.channels).toHaveLength(1);
    const ch = page.channels[0]!;
    expect(ch.participantCount).toBe(12);
    expect(ch.lastActivityAt).toBe("2026-09-19T00:05:00.000Z");
    expect(ch.lastReadMsgId).toBe(40);
    expect(ch.unreadCount).toBe(99);
    expect(ch.unreadCountCapped).toBe(true);
    expect(ch.lastMessage?.content).toBe("");
    expect(ch.lastMessage?.attachments?.[0]?.url).toBeUndefined();

    expect(
      normalizeUnreadSummary({
        unread_channels: 3,
        unread_messages: 17,
        capped: false,
      }),
    ).toEqual({
      unreadChannels: 3,
      unreadMessages: 17,
      capped: false,
    });
  });

  it("rejects malformed payloads strictly", () => {
    expect(() => normalizeChannelListPage({ channels: "bad" })).toThrow(
      InvalidPayloadError,
    );
    expect(() =>
      normalizeUnreadSummary({ unread_channels: -1, unread_messages: 0 }),
    ).toThrow(InvalidPayloadError);
    expect(() =>
      normalizeUnreadSummary({
        unread_channels: 1,
        unread_messages: 1,
        capped: "false" as unknown as boolean,
      }),
    ).toThrow(InvalidPayloadError);
    expect(() =>
      normalizeChannelSummary({
        type: "direct",
        created_at: "2026-09-19T00:00:00.000Z",
        updated_at: "2026-09-19T00:00:00.000Z",
      }),
    ).toThrow(InvalidPayloadError);
    expect(() =>
      normalizeChannelSummary({
        id: "c-bad",
        type: "direct",
        status: "bogus",
        created_at: "2026-09-19T00:00:00.000Z",
        updated_at: "2026-09-19T00:00:00.000Z",
      }),
    ).toThrow(InvalidPayloadError);
    expect(() =>
      normalizeChannelSummary({
        id: "c-bad",
        type: "direct",
        unread_count: "-5" as unknown as number,
        created_at: "2026-09-19T00:00:00.000Z",
        updated_at: "2026-09-19T00:00:00.000Z",
      }),
    ).toThrow(InvalidPayloadError);
    const summary = normalizeChannelSummary({
      id: "c-2",
      type: "direct",
      status: "active",
      metadata: {},
      created_at: "2026-09-19T00:00:00.000Z",
      updated_at: "2026-09-19T00:00:00.000Z",
      participants: [],
    });
    expect(summary.lastActivityAt).toBe("2026-09-19T00:00:00.000Z");
    expect(summary.participantCount).toBe(0);
  });

  it("formats honest unread total and per-channel badges", () => {
    expect(formatUnreadTotalBadge(0, false)).toBeNull();
    expect(formatUnreadTotalBadge(0, true)).toBeNull();
    expect(formatUnreadTotalBadge(1, true)).toBe("1+");
    expect(formatUnreadTotalBadge(5, false)).toBe("5");
    expect(formatUnreadTotalBadge(120, true)).toBe("99+");
    expect(formatChannelUnreadBadge(0, false)).toBeNull();
    expect(formatChannelUnreadBadge(4, false)).toBe("4");
    expect(formatChannelUnreadBadge(99, true)).toBe("99+");
  });
});

describe("channelTitles conformance vectors", () => {
  for (const vector of fixtures.channelTitles as Array<{
    name: string;
    metadata: Record<string, unknown>;
    participants: ChannelSummary["participants"];
    participantCount: number;
    currentUserId: string;
    expected: string;
  }>) {
    it(vector.name, () => {
      expect(
        resolveChannelTitle(
          {
            metadata: vector.metadata,
            participants: vector.participants,
            participantCount: vector.participantCount,
          },
          vector.currentUserId,
        ),
      ).toBe(vector.expected);
    });
  }
});

describe("channelListReducer conformance vectors", () => {
  for (const vector of fixtures.channelListReducers as Array<{
    name: string;
    initial: ChannelSummary[];
    action: ChannelListAction;
    expected: ChannelSummary[];
  }>) {
    it(vector.name, () => {
      expect(channelListReducer(vector.initial, vector.action)).toEqual(
        vector.expected,
      );
    });
  }
});

describe("createChannelListController", () => {
  it("loads pages, applies live message/read/capability events, and preserves cursor across silent refresh", async () => {
    const client = new FakeChatClient("alice");
    const c1 = makeSummary("c-1", {
      lastActivityAt: "2026-09-19T00:02:00.000Z",
      unreadCount: 1,
    });
    const c2 = makeSummary("c-2", {
      lastActivityAt: "2026-09-19T00:01:00.000Z",
      unreadCount: 0,
    });
    const c3 = makeSummary("c-3", {
      lastActivityAt: "2026-09-19T00:00:30.000Z",
      unreadCount: 0,
    });

    client.answerListChannels = async (params) => {
      if (params?.cursor === "p2") {
        return { channels: [c3], nextCursor: "p3" };
      }
      return { channels: [c1, c2], nextCursor: "p2" };
    };

    const controller = createChannelListController(client, {
      limit: 2,
      refreshDebounceMs: 0,
    });
    await flush();

    expect(controller.getSnapshot().loading).toBe(false);
    expect(controller.getSnapshot().channels.map((c) => c.id)).toEqual([
      "c-1",
      "c-2",
    ]);
    expect(controller.getSnapshot().hasMore).toBe(true);

    // Load page 2 -> cursor advances to "p3".
    await controller.loadMore();
    expect(controller.getSnapshot().channels.map((c) => c.id)).toEqual([
      "c-1",
      "c-2",
      "c-3",
    ]);

    // Incoming message on c-2 bumps c-2 above c-1 and increments unread.
    client.emit(
      "message",
      makeMessage(50, {
        channelId: "c-2",
        senderId: "bob",
        content: "ping",
        createdAt: "2026-09-19T00:05:00.000Z",
      }),
    );
    expect(controller.getSnapshot().channels.map((c) => c.id)).toEqual([
      "c-2",
      "c-1",
      "c-3",
    ]);
    expect(controller.getSnapshot().channels[0]!.unreadCount).toBe(1);

    // Read update clears c-2 unread.
    client.emit("read", "c-2", "alice", 50);
    expect(controller.getSnapshot().channels[0]!.unreadCount).toBe(0);

    // Capabilities revocation removes c-3.
    client.emit("capabilities", "c-3", []);
    expect(controller.getSnapshot().channels.map((c) => c.id)).toEqual([
      "c-2",
      "c-1",
    ]);

    // Unsubscribes cleanly on destroy.
    controller.destroy();
    expect(client.subscribers("message")).toBe(0);
    expect(client.subscribers("read")).toBe(0);
  });

  it("resets on identity switch and unauthorized, dropping stale in-flight replies", async () => {
    const client = new FakeChatClient("alice");
    const firstReply = deferred<{
      channels: ChannelSummary[];
      nextCursor: string | null;
    }>();
    let calls = 0;
    client.answerListChannels = async () => {
      calls += 1;
      if (calls === 1) return firstReply.promise;
      return { channels: [makeSummary("bob-ch")], nextCursor: null };
    };

    const controller = createChannelListController(client, {
      refreshDebounceMs: 0,
    });
    // Switch identity before alice's reply resolves.
    client.userId = "bob";
    client.emit("identityReset", "switched");
    await flush();

    // Now resolve alice's stale reply -> must be ignored!
    firstReply.resolve({
      channels: [makeSummary("alice-ch")],
      nextCursor: null,
    });
    await flush();

    expect(controller.getSnapshot().channels.map((c) => c.id)).toEqual([
      "bob-ch",
    ]);

    // Unauthorized clears channels and sets AuthError without requesting again.
    const callsBeforeUnauth = calls;
    client.emit("identityReset", "unauthorized");
    await flush();
    expect(controller.getSnapshot().channels).toEqual([]);
    expect(controller.getSnapshot().error).toBeInstanceOf(AuthError);
    expect(calls).toBe(callsBeforeUnauth);

    controller.destroy();
  });
});

describe("createUnreadSummaryController", () => {
  it("loads summary and refreshes on incoming unread events", async () => {
    vi.useFakeTimers();
    try {
      const client = new FakeChatClient("alice");
      let unreadMessages = 2;
      client.answerUnreadSummary = async () => ({
        unreadChannels: unreadMessages > 0 ? 1 : 0,
        unreadMessages,
        capped: false,
      });

      const controller = createUnreadSummaryController(client, {
        refreshDebounceMs: 50,
      });
      await vi.runAllTimersAsync();
      expect(controller.getSnapshot()).toMatchObject({
        unreadChannels: 1,
        unreadMessages: 2,
        capped: false,
        loading: false,
      });

      unreadMessages = 0;
      client.emit("read", "c-1", "alice", 42);
      await vi.advanceTimersByTimeAsync(60);
      expect(controller.getSnapshot()).toMatchObject({
        unreadChannels: 0,
        unreadMessages: 0,
      });

      controller.destroy();
      expect(client.subscribers("read")).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes updates under sustained bursts without starving (single-flight + dirty)", async () => {
    const client = new FakeChatClient("alice");
    const replies: Array<
      ReturnType<
        typeof deferred<{
          unreadChannels: number;
          unreadMessages: number;
          capped: boolean;
        }>
      >
    > = [];
    client.answerUnreadSummary = () => {
      const d = deferred<{
        unreadChannels: number;
        unreadMessages: number;
        capped: boolean;
      }>();
      replies.push(d);
      return d.promise;
    };

    const controller = createUnreadSummaryController(client, {
      refreshDebounceMs: 0,
    });
    expect(replies).toHaveLength(1);

    // Emit several messages while the first request is in flight: coalesces into 1 dirty refresh.
    client.emit(
      "message",
      makeMessage(1, { channelId: "c-1", senderId: "bob" }),
    );
    client.emit(
      "message",
      makeMessage(2, { channelId: "c-1", senderId: "bob" }),
    );
    expect(replies).toHaveLength(1);

    // First reply MUST still publish (not discarded!), then trigger 1 trailing dirty request.
    replies[0]!.resolve({
      unreadChannels: 1,
      unreadMessages: 1,
      capped: false,
    });
    await flush();
    expect(controller.getSnapshot().unreadMessages).toBe(1);
    expect(controller.getSnapshot().loading).toBe(false);
    expect(replies).toHaveLength(2);

    replies[1]!.resolve({
      unreadChannels: 1,
      unreadMessages: 2,
      capped: false,
    });
    await flush();
    expect(controller.getSnapshot().unreadMessages).toBe(2);
    controller.destroy();
  });
});

describe("adversarial channel list controller races", () => {
  it("fences revoked channels against delayed in-flight REST pages", async () => {
    const client = new FakeChatClient("alice");
    const page1 = deferred<{
      channels: ChannelSummary[];
      nextCursor: string | null;
    }>();
    client.answerListChannels = () => page1.promise;

    const controller = createChannelListController(client, {
      refreshDebounceMs: 0,
    });
    // Revoke c-1 BEFORE the initial REST page finishes.
    client.emit("capabilities", "c-1", []);
    page1.resolve({
      channels: [makeSummary("c-1"), makeSummary("c-2")],
      nextCursor: null,
    });
    await flush();

    expect(controller.getSnapshot().channels.map((c) => c.id)).toEqual(["c-2"]);
    controller.destroy();
  });

  it("clears cached rows on HTTP 403 discovery refusal and clears loading on cancellation", async () => {
    const client = new FakeChatClient("alice");
    let mode: "ok" | "cancel" | "forbid" = "ok";
    client.answerListChannels = async () => {
      if (mode === "cancel") throw new RequestCancelledError();
      if (mode === "forbid") throw new HttpResponseError(403, "denied");
      return { channels: [makeSummary("c-1")], nextCursor: null };
    };

    const controller = createChannelListController(client, {
      refreshDebounceMs: 0,
    });
    await flush();
    expect(controller.getSnapshot().channels).toHaveLength(1);

    // Cancelled refresh clears loading without dropping rows.
    mode = "cancel";
    await controller.refresh();
    expect(controller.getSnapshot().loading).toBe(false);
    expect(controller.getSnapshot().channels).toHaveLength(1);

    // 403 clears cached rows and surfaces error.
    mode = "forbid";
    await controller.refresh();
    expect(controller.getSnapshot().channels).toEqual([]);
    expect(controller.getSnapshot().error).toBeInstanceOf(HttpResponseError);
    controller.destroy();
  });

  it("replays live messages arriving during refresh and applies delete-before-insert tombstones", async () => {
    const client = new FakeChatClient("alice");
    const msg10 = makeMessage(10, {
      channelId: "c-1",
      senderId: "bob",
      content: "old",
      createdAt: "2026-09-19T00:01:00.000Z",
    });
    const msg11 = makeMessage(11, {
      channelId: "c-1",
      senderId: "bob",
      content: "to delete",
      createdAt: "2026-09-19T00:02:00.000Z",
    });
    const refreshAfterDelete = deferred<{
      channels: ChannelSummary[];
      nextCursor: string | null;
    }>();
    let listCalls = 0;

    client.answerListChannels = () => {
      listCalls += 1;
      if (listCalls === 1) {
        return Promise.resolve({
          channels: [
            makeSummary("c-1", {
              lastActivityAt: "2026-09-19T00:02:00.000Z",
              lastMessage: msg11,
              unreadCount: 2,
            }),
          ],
          nextCursor: null,
        });
      }
      return refreshAfterDelete.promise;
    };

    const controller = createChannelListController(client, {
      refreshDebounceMs: 0,
    });
    await flush();

    // Trigger a deletion silent refresh, then receive live message 12 while it's in flight.
    client.emit("messageDeleted", "c-1", 11);
    const msg12 = makeMessage(12, {
      channelId: "c-1",
      senderId: "bob",
      content: "live during refresh",
      createdAt: "2026-09-19T00:03:00.000Z",
    });
    client.emit("message", msg12);

    // Resolve the silent refresh with server's post-delete state (msg10, unread 1):
    // msg12 (id > 10) is replayed on top so the live message is NOT lost!
    refreshAfterDelete.resolve({
      channels: [
        makeSummary("c-1", {
          lastActivityAt: "2026-09-19T00:01:00.000Z",
          lastMessage: msg10,
          unreadCount: 1,
        }),
      ],
      nextCursor: null,
    });
    await flush();
    expect(controller.getSnapshot().channels[0]!.lastMessage?.id).toBe(12);
    expect(controller.getSnapshot().channels[0]!.unreadCount).toBe(2);

    // Delete-before-insert tombstone prevents resurrected deleted message.
    client.emit("messageDeleted", "c-1", 13);
    client.emit(
      "message",
      makeMessage(13, {
        channelId: "c-1",
        senderId: "bob",
        content: "ghost",
        createdAt: "2026-09-19T00:04:00.000Z",
      }),
    );
    expect(controller.getSnapshot().channels[0]!.lastMessage?.id).toBe(12);
    controller.destroy();
  });

  it("prevents older loadMore from resurrecting a revoked channel after refresh or repopulating after 403", async () => {
    const client = new FakeChatClient("alice");
    const stalePage2 = deferred<{
      channels: ChannelSummary[];
      nextCursor: string | null;
    }>();
    let callCount = 0;
    client.answerListChannels = (params) => {
      callCount += 1;
      if (params?.cursor === "p2") return stalePage2.promise;
      if (callCount === 1) {
        return Promise.resolve({
          channels: [makeSummary("c-a")],
          nextCursor: "p2",
        });
      }
      return Promise.resolve({
        channels: [makeSummary("c-a")],
        nextCursor: null,
      });
    };

    const controller = createChannelListController(client, {
      refreshDebounceMs: 0,
    });
    await flush();

    // Start loadMore (which will resolve later with revoked c-b).
    const loadMorePromise = controller.loadMore();
    // Revoke c-b and complete a newer refresh without c-b.
    client.emit("capabilities", "c-b", []);
    await controller.refresh();
    // Now resolve the older loadMore containing c-b -> MUST be ignored!
    stalePage2.resolve({
      channels: [makeSummary("c-b")],
      nextCursor: null,
    });
    await loadMorePromise;
    expect(controller.getSnapshot().channels.map((c) => c.id)).toEqual(["c-a"]);

    // Now test 403 invalidating a concurrent loadMore.
    const delayedPage2 = deferred<{
      channels: ChannelSummary[];
      nextCursor: string | null;
    }>();
    let mode: "init" | "forbid" = "init";
    client.answerListChannels = (params) => {
      if (params?.cursor === "p2b") return delayedPage2.promise;
      if (mode === "forbid") {
        return Promise.reject(new HttpResponseError(403, "denied"));
      }
      return Promise.resolve({
        channels: [makeSummary("c-a")],
        nextCursor: "p2b",
      });
    };
    await controller.refresh();
    const p2 = controller.loadMore();
    mode = "forbid";
    await controller.refresh();
    expect(controller.getSnapshot().channels).toEqual([]);
    expect(controller.getSnapshot().error).toBeInstanceOf(HttpResponseError);

    // Delayed loadMore resolves AFTER 403 -> MUST NOT repopulate or clear error!
    delayedPage2.resolve({
      channels: [makeSummary("c-z")],
      nextCursor: null,
    });
    await p2;
    expect(controller.getSnapshot().channels).toEqual([]);
    expect(controller.getSnapshot().error).toBeInstanceOf(HttpResponseError);
    controller.destroy();
  });

  it("does not double-count replayed messages already in refresh snapshot and reconciles full multi-page window", async () => {
    const client = new FakeChatClient("alice");
    const refreshReply = deferred<{
      channels: ChannelSummary[];
      nextCursor: string | null;
    }>();
    let stage = 0;
    client.answerListChannels = (params) => {
      if (stage === 0) {
        if (params?.cursor === "p2") {
          return Promise.resolve({
            channels: [
              makeSummary("c-2", {
                lastActivityAt: "2026-09-19T00:01:00.000Z",
                lastMessage: makeMessage(20, {
                  channelId: "c-2",
                  senderId: "bob",
                }),
                unreadCount: 2,
              }),
            ],
            nextCursor: null,
          });
        }
        return Promise.resolve({
          channels: [
            makeSummary("c-1", { lastActivityAt: "2026-09-19T00:02:00.000Z" }),
          ],
          nextCursor: "p2",
        });
      }
      if (params?.cursor === "p2-fresh") {
        return Promise.resolve({
          channels: [
            makeSummary("c-2", {
              lastActivityAt: "2026-09-19T00:00:30.000Z",
              lastMessage: makeMessage(19, {
                channelId: "c-2",
                senderId: "bob",
              }),
              unreadCount: 1,
            }),
          ],
          nextCursor: null,
        });
      }
      return refreshReply.promise;
    };

    const controller = createChannelListController(client, {
      refreshDebounceMs: 0,
    });
    await flush();
    await controller.loadMore();
    expect(controller.getSnapshot().channels.map((c) => c.id)).toEqual([
      "c-1",
      "c-2",
    ]);

    // Trigger page-2 deletion -> multi-page silent refresh starts.
    stage = 1;
    client.emit("messageDeleted", "c-2", 20);
    // Two messages arrive on c-1 while refresh is in flight (server already includes both!).
    const m30 = makeMessage(30, {
      channelId: "c-1",
      senderId: "bob",
      createdAt: "2026-09-19T00:05:00.000Z",
    });
    const m31 = makeMessage(31, {
      channelId: "c-1",
      senderId: "bob",
      createdAt: "2026-09-19T00:06:00.000Z",
    });
    client.emit("message", m30);
    client.emit("message", m31);

    refreshReply.resolve({
      channels: [
        makeSummary("c-1", {
          lastActivityAt: "2026-09-19T00:06:00.000Z",
          lastMessage: m31,
          unreadCount: 2,
        }),
      ],
      nextCursor: "p2-fresh",
    });
    await flush();

    // c-1 must have unreadCount 2 (NOT 3 or 4!), and page-2 c-2 must be reconciled to msg 19 / unread 1!
    const c1 = controller.getSnapshot().channels.find((c) => c.id === "c-1")!;
    const c2 = controller.getSnapshot().channels.find((c) => c.id === "c-2")!;
    expect(c1.unreadCount).toBe(2);
    expect(c2.lastMessage?.id).toBe(19);
    expect(c2.unreadCount).toBe(1);
    controller.destroy();
  });

  it("isolates unread summary single-flight ownership across identity resets and rejects malformed nested fields", async () => {
    const client = new FakeChatClient("alice");
    const aliceReply = deferred<{
      unreadChannels: number;
      unreadMessages: number;
      capped: boolean;
    }>();
    const bobReply1 = deferred<{
      unreadChannels: number;
      unreadMessages: number;
      capped: boolean;
    }>();
    let calls = 0;
    client.answerUnreadSummary = () => {
      calls += 1;
      if (calls === 1) return aliceReply.promise;
      if (calls === 2) return bobReply1.promise;
      return Promise.resolve({
        unreadChannels: 1,
        unreadMessages: 10,
        capped: false,
      });
    };

    const unread = createUnreadSummaryController(client, {
      refreshDebounceMs: 0,
    });
    // Switch to bob while alice's request is still in flight.
    client.userId = "bob";
    client.emit("identityReset", "switched");
    // Now resolve alice's old request -> its finally MUST NOT clear bob's activeToken!
    aliceReply.resolve({ unreadChannels: 9, unreadMessages: 99, capped: true });
    await flush();
    // Emit message for bob -> must coalesce into dirty (NOT launch overlapping 3rd call yet!).
    client.emit(
      "message",
      makeMessage(1, { channelId: "c-1", senderId: "carol" }),
    );
    expect(calls).toBe(2);

    bobReply1.resolve({ unreadChannels: 1, unreadMessages: 1, capped: false });
    await flush();
    expect(calls).toBe(3);
    expect(unread.getSnapshot().unreadMessages).toBe(10);
    unread.destroy();

    // Nested malformed fields rejected by normalizeChannelSummary.
    expect(() =>
      normalizeChannelSummary({
        id: "c-1",
        type: "direct",
        created_at: "2026-09-19T00:00:00.000Z",
        updated_at: "2026-09-19T00:00:00.000Z",
        participants: [{ user_id: { bad: true } }],
      }),
    ).toThrow(InvalidPayloadError);
    expect(() =>
      normalizeChannelSummary({
        id: "c-1",
        type: "direct",
        created_at: "2026-09-19T00:00:00.000Z",
        updated_at: "2026-09-19T00:00:00.000Z",
        my_capabilities: "channel.read",
      }),
    ).toThrow(InvalidPayloadError);
    expect(() =>
      normalizeChannelSummary({
        id: "c-1",
        type: "direct",
        created_at: "2026-09-19T00:00:00.000Z",
        updated_at: "2026-09-19T00:00:00.000Z",
        last_message: {
          id: 1,
          channel_id: 123,
          sender_id: "bob",
          type: "text",
          content: "hi",
          is_deleted: "false",
          created_at: "2026-09-19T00:00:00.000Z",
        },
      }),
    ).toThrow(InvalidPayloadError);
  });

  it("coordinates permanent 403 refusal across list, unread, and superseded loadMore on one client", async () => {
    // Direction 1: list returns 403 while unread is in flight -> delayed unread must NOT publish.
    {
      const client = new FakeChatClient("alice");
      const listDeferred = deferred<{
        channels: ChannelSummary[];
        nextCursor: string | null;
      }>();
      const unreadDeferred = deferred<{
        unreadChannels: number;
        unreadMessages: number;
        capped: boolean;
      }>();
      client.answerListChannels = () => listDeferred.promise;
      client.answerUnreadSummary = () => unreadDeferred.promise;

      const list = createChannelListController(client, {
        refreshDebounceMs: 0,
      });
      const unread = createUnreadSummaryController(client, {
        refreshDebounceMs: 0,
      });

      listDeferred.reject(new HttpResponseError(403, "forbidden"));
      await flush();
      unreadDeferred.resolve({
        unreadChannels: 2,
        unreadMessages: 7,
        capped: false,
      });
      await flush();

      expect(list.getSnapshot().error).toBeInstanceOf(HttpResponseError);
      expect(unread.getSnapshot().unreadMessages).toBe(0);
      expect(unread.getSnapshot().error).toBeInstanceOf(HttpResponseError);
      list.destroy();
      unread.destroy();
    }

    // Direction 2: unread returns 403 while list is in flight -> delayed list must NOT publish.
    {
      const client = new FakeChatClient("alice");
      const listDeferred = deferred<{
        channels: ChannelSummary[];
        nextCursor: string | null;
      }>();
      const unreadDeferred = deferred<{
        unreadChannels: number;
        unreadMessages: number;
        capped: boolean;
      }>();
      client.answerListChannels = () => listDeferred.promise;
      client.answerUnreadSummary = () => unreadDeferred.promise;

      const list = createChannelListController(client, {
        refreshDebounceMs: 0,
      });
      const unread = createUnreadSummaryController(client, {
        refreshDebounceMs: 0,
      });

      unreadDeferred.reject(new HttpResponseError(403, "forbidden"));
      await flush();
      listDeferred.resolve({
        channels: [makeSummary("c-a")],
        nextCursor: "p2",
      });
      await flush();

      expect(list.getSnapshot().channels).toEqual([]);
      expect(list.getSnapshot().hasMore).toBe(false);
      expect(list.getSnapshot().error).toBeInstanceOf(HttpResponseError);
      list.destroy();
      unread.destroy();
    }

    // Direction 3: loadMore returns 403 AFTER refresh supersedes its pagination token.
    {
      const client = new FakeChatClient("alice");
      const loadMoreDeferred = deferred<{
        channels: ChannelSummary[];
        nextCursor: string | null;
      }>();
      const refreshDeferred = deferred<{
        channels: ChannelSummary[];
        nextCursor: string | null;
      }>();
      let rootCalls = 0;
      client.answerListChannels = (params) => {
        if (params?.cursor === "p2") return loadMoreDeferred.promise;
        rootCalls += 1;
        if (rootCalls === 1) {
          return Promise.resolve({
            channels: [makeSummary("c-a")],
            nextCursor: "p2",
          });
        }
        return refreshDeferred.promise;
      };

      const list = createChannelListController(client, {
        refreshDebounceMs: 0,
      });
      await flush();
      expect(list.getSnapshot().channels.map((c) => c.id)).toEqual(["c-a"]);

      const lm = list.loadMore();
      const rf = list.refresh(); // supersedes loadMore's paginationEpoch
      loadMoreDeferred.reject(new HttpResponseError(403, "forbidden"));
      await lm;
      refreshDeferred.resolve({
        channels: [makeSummary("c-a")],
        nextCursor: null,
      });
      await rf;

      expect(list.getSnapshot().channels).toEqual([]);
      expect(list.getSnapshot().error).toBeInstanceOf(HttpResponseError);
      list.destroy();
    }
  });

  it("preserves out-of-order replay unread counts and avoids double-counting delayed older live messages", async () => {
    // Case A: REST snapshot has msg 20 (unread 0); live msgs 22 then 21 arrive during refresh -> unread must be 2.
    {
      const client = new FakeChatClient("alice");
      const refreshDeferred = deferred<{
        channels: ChannelSummary[];
        nextCursor: string | null;
      }>();
      let calls = 0;
      client.answerListChannels = () => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            channels: [
              makeSummary("c-1", {
                lastMessage: makeMessage(20, { channelId: "c-1" }),
                unreadCount: 0,
              }),
            ],
            nextCursor: null,
          });
        }
        return refreshDeferred.promise;
      };
      const list = createChannelListController(client, {
        refreshDebounceMs: 0,
      });
      await flush();

      const rf = list.refresh();
      client.emit(
        "message",
        makeMessage(22, {
          channelId: "c-1",
          senderId: "bob",
          createdAt: "2026-09-19T00:05:00.000Z",
        }),
      );
      client.emit(
        "message",
        makeMessage(21, {
          channelId: "c-1",
          senderId: "bob",
          createdAt: "2026-09-19T00:04:00.000Z",
        }),
      );
      expect(list.getSnapshot().channels[0]!.unreadCount).toBe(2);

      refreshDeferred.resolve({
        channels: [
          makeSummary("c-1", {
            lastMessage: makeMessage(20, { channelId: "c-1" }),
            unreadCount: 0,
          }),
        ],
        nextCursor: null,
      });
      await rf;
      expect(list.getSnapshot().channels[0]!.unreadCount).toBe(2);
      expect(list.getSnapshot().channels[0]!.lastMessage?.id).toBe(22);
      list.destroy();
    }

    // Case B: REST returns msg 22 with unread 2; delayed msg 21 arrives via WS -> must NOT become 3, reconciles cleanly.
    {
      const client = new FakeChatClient("alice");
      let calls = 0;
      client.answerListChannels = async () => {
        calls += 1;
        return {
          channels: [
            makeSummary("c-1", {
              lastMessage: makeMessage(22, { channelId: "c-1" }),
              unreadCount: 2,
            }),
          ],
          nextCursor: null,
        };
      };
      const list = createChannelListController(client, {
        refreshDebounceMs: 0,
      });
      await flush();
      expect(list.getSnapshot().channels[0]!.unreadCount).toBe(2);

      client.emit(
        "message",
        makeMessage(21, {
          channelId: "c-1",
          senderId: "bob",
          createdAt: "2026-09-19T00:04:00.000Z",
        }),
      );
      expect(list.getSnapshot().channels[0]!.unreadCount).toBe(2);
      await flush();
      expect(list.getSnapshot().channels[0]!.unreadCount).toBe(2);
      expect(calls).toBe(2); // single reconciliation refresh, no loop
      list.destroy();
    }
  });

  it("rescues a channel that moves across page boundaries during multi-page refresh", async () => {
    const client = new FakeChatClient("alice");
    const page2Refresh = deferred<{
      channels: ChannelSummary[];
      nextCursor: string | null;
    }>();
    let rootCalls = 0;
    let p2Calls = 0;
    const chA = makeSummary("c-a", {
      lastActivityAt: "2026-09-19T00:02:00.000Z",
      lastMessage: makeMessage(10, {
        channelId: "c-a",
        createdAt: "2026-09-19T00:02:00.000Z",
      }),
    });
    const chB = makeSummary("c-b", {
      lastActivityAt: "2026-09-19T00:01:00.000Z",
      lastMessage: makeMessage(5, {
        channelId: "c-b",
        createdAt: "2026-09-19T00:01:00.000Z",
      }),
    });
    const liveB = makeMessage(15, {
      channelId: "c-b",
      senderId: "bob",
      content: "Moved to top",
      createdAt: "2026-09-19T00:05:00.000Z",
    });

    client.answerListChannels = (params) => {
      if (params?.cursor === "p2") {
        p2Calls += 1;
        if (p2Calls === 1) {
          return Promise.resolve({ channels: [chB], nextCursor: null });
        }
        return page2Refresh.promise;
      }
      if (params?.cursor === "p2-after-b") {
        return Promise.resolve({ channels: [chA], nextCursor: null });
      }
      rootCalls += 1;
      if (rootCalls <= 2) {
        return Promise.resolve({ channels: [chA], nextCursor: "p2" });
      }
      // Trailing reconciliation refresh sees B on page 1, A on page 2.
      return Promise.resolve({
        channels: [
          makeSummary("c-b", {
            lastActivityAt: liveB.createdAt,
            lastMessage: liveB,
            unreadCount: 1,
          }),
        ],
        nextCursor: "p2-after-b",
      });
    };

    const list = createChannelListController(client, {
      limit: 1,
      refreshDebounceMs: 0,
    });
    await flush();
    await list.loadMore();
    expect(list.getSnapshot().channels.map((c) => c.id)).toEqual([
      "c-a",
      "c-b",
    ]);

    // Trigger reconnect 2-page refresh: page 1 returns [A], then live message moves B above A.
    client.emit("connectionState", "connected");
    await flush();
    client.emit("message", liveB);
    // Page 2 returns empty because B moved above A's cursor.
    page2Refresh.resolve({ channels: [], nextCursor: null });
    await flush();

    // B must NEVER disappear and must sort above A with unreadCount=1.
    expect(list.getSnapshot().channels.map((c) => c.id)).toEqual([
      "c-b",
      "c-a",
    ]);
    expect(list.getSnapshot().channels[0]!.unreadCount).toBe(1);
    list.destroy();
  });

  it("reconciles list and unread counts on visibility-changing edits, pins deletion tombstones while in flight, and reconciles truncated departures", async () => {
    const client = new FakeChatClient("alice");
    let listCalls = 0;
    let unreadCalls = 0;
    const delayedInitial = deferred<{
      channels: ChannelSummary[];
      nextCursor: string | null;
    }>();
    client.answerListChannels = () => {
      listCalls += 1;
      if (listCalls === 1) return delayedInitial.promise;
      return Promise.resolve({
        channels: [
          makeSummary("c-1", {
            participants: Array.from({ length: 10 }, (_, i) => ({
              userId: `u-${i}`,
              role: "member",
              metadata: {},
              joinedAt: "2026-09-19T00:00:00.000Z",
              isOnline: false,
              presenceKnown: false,
              isAgent: false,
            })),
            participantCount: 12,
            lastMessage: makeMessage(50, {
              channelId: "c-1",
              senderId: "bob",
              content: "visible",
            }),
            unreadCount: 0,
          }),
        ],
        nextCursor: null,
      });
    };
    client.answerUnreadSummary = async () => {
      unreadCalls += 1;
      return { unreadChannels: 0, unreadMessages: 0, capped: false };
    };

    const list = createChannelListController(client, { refreshDebounceMs: 0 });
    const unread = createUnreadSummaryController(client, {
      refreshDebounceMs: 0,
    });

    // Deliver 205 deletion events while initial REST is in flight, starting with id=100.
    for (let id = 100; id < 305; id++) {
      client.emit("messageDeleted", "c-1", id);
    }
    // Delayed initial REST contains deleted msg 100 -> must STILL be scrubbed!
    delayedInitial.resolve({
      channels: [
        makeSummary("c-1", {
          lastMessage: makeMessage(100, {
            channelId: "c-1",
            content: "should be scrubbed",
          }),
        }),
      ],
      nextCursor: null,
    });
    await flush();
    expect(list.getSnapshot().channels[0]!.lastMessage?.id).toBe(50);

    // Visibility-changing message.updated reconciles both list and aggregate unread.
    const listBeforeEdit = listCalls;
    const unreadBeforeEdit = unreadCalls;
    client.emit("messageUpdated", {
      id: 50,
      channelId: "c-1",
      content: "now hidden",
      metadata: { visible_to: ["bob"] },
      updatedAt: "2026-09-19T00:10:00.000Z",
    });
    await flush();
    expect(listCalls).toBeGreaterThan(listBeforeEdit);
    expect(unreadCalls).toBeGreaterThan(unreadBeforeEdit);

    // Visible participant leaving a truncated 12-member preview triggers refresh to backfill 10th slot.
    const listBeforeLeave = listCalls;
    client.emit("participantLeft", "c-1", "u-0");
    await flush();
    expect(listCalls).toBeGreaterThan(listBeforeLeave);

    list.destroy();
    unread.destroy();
  });

  it("preserves read and non-last deletion events during initial load and pagination, reconciles capped unread on outgoing/system messages, and avoids duplicate unread after 200 seen evictions", async () => {
    // 1. Page 2 receives read through 21 (full), read through 20 (partial), and deletion of 20.
    for (const scenario of [
      "p2_read_full",
      "p2_read_partial",
      "p2_delete_unread",
      "p1_read_partial",
      "p1_delete_unread",
    ] as const) {
      const client = new FakeChatClient("alice");
      const deferredPage = deferred<{
        channels: ChannelSummary[];
        nextCursor: string | null;
      }>();
      let rootCalls = 0;
      let p2Calls = 0;
      const staleSummary = (id: string) =>
        makeSummary(id, {
          lastMessage: makeMessage(21, { channelId: id, senderId: "bob" }),
          lastReadMsgId: 19,
          unreadCount: 2,
        });
      const reconciledSummary = (id: string) =>
        makeSummary(id, {
          lastMessage: makeMessage(21, { channelId: id, senderId: "bob" }),
          lastReadMsgId: scenario.includes("read_partial") ? 20 : 19,
          unreadCount: 1,
        });

      client.answerListChannels = (params) => {
        if (scenario.startsWith("p1_")) {
          rootCalls += 1;
          if (rootCalls === 1) return deferredPage.promise;
          return Promise.resolve({
            channels: [reconciledSummary("c-1")],
            nextCursor: null,
          });
        }
        if (params?.cursor === "p2") {
          p2Calls += 1;
          if (p2Calls === 1) return deferredPage.promise;
          return Promise.resolve({
            channels: [reconciledSummary("c-2")],
            nextCursor: null,
          });
        }
        return Promise.resolve({
          channels: [makeSummary("c-1")],
          nextCursor: "p2",
        });
      };

      const list = createChannelListController(client, {
        refreshDebounceMs: 0,
      });

      if (scenario.startsWith("p2_")) {
        await flush();
        const lm = list.loadMore();
        if (scenario === "p2_read_full") {
          client.emit("read", "c-2", "alice", 21);
        } else if (scenario === "p2_read_partial") {
          client.emit("read", "c-2", "alice", 20);
        } else {
          client.emit("messageDeleted", "c-2", 20);
        }
        deferredPage.resolve({
          channels: [staleSummary("c-2")],
          nextCursor: null,
        });
        await lm;
        await flush();
        const ch2 = list.getSnapshot().channels.find((c) => c.id === "c-2")!;
        expect(ch2.unreadCount).toBe(scenario === "p2_read_full" ? 0 : 1);
      } else {
        if (scenario === "p1_read_partial") {
          client.emit("read", "c-1", "alice", 20);
        } else {
          client.emit("messageDeleted", "c-1", 20);
        }
        deferredPage.resolve({
          channels: [staleSummary("c-1")],
          nextCursor: null,
        });
        await flush();
        expect(list.getSnapshot().channels[0]!.unreadCount).toBe(1);
      }
      list.destroy();
    }

    // 2. Capped aggregate refreshes on outgoing and system messages.
    {
      const client = new FakeChatClient("alice");
      let unreadCalls = 0;
      client.answerUnreadSummary = async () => {
        unreadCalls += 1;
        return {
          unreadChannels: unreadCalls === 1 ? 1 : 0,
          unreadMessages: unreadCalls === 1 ? 1 : 0,
          capped: true,
        };
      };
      const unread = createUnreadSummaryController(client, {
        refreshDebounceMs: 0,
      });
      await flush();
      expect(unread.getSnapshot().unreadMessages).toBe(1);
      client.emit(
        "message",
        makeMessage(50, {
          channelId: "c-other",
          senderId: "alice",
          type: "text",
        }),
      );
      await flush();
      expect(unreadCalls).toBe(2);
      expect(unread.getSnapshot().unreadMessages).toBe(0);

      client.emit(
        "message",
        makeMessage(51, {
          channelId: "c-other",
          senderId: "bob",
          type: "system",
        }),
      );
      await flush();
      expect(unreadCalls).toBe(3);
      unread.destroy();
    }

    // 2b. Outgoing and system messages arriving during an in-flight silent refresh
    // that transitions from uncapped to capped must schedule trailing reconciliation.
    for (const kind of ["outgoing", "system"] as const) {
      const client = new FakeChatClient("alice");
      let unreadCalls = 0;
      const silentRefresh = deferred<{
        unreadChannels: number;
        unreadMessages: number;
        capped: boolean;
      }>();
      client.answerUnreadSummary = () => {
        unreadCalls += 1;
        if (unreadCalls === 1) {
          return Promise.resolve({
            unreadChannels: 1,
            unreadMessages: 1,
            capped: false,
          });
        }
        if (unreadCalls === 2) return silentRefresh.promise;
        return Promise.resolve({
          unreadChannels: 0,
          unreadMessages: 0,
          capped: true,
        });
      };
      const unread = createUnreadSummaryController(client, {
        refreshDebounceMs: 0,
      });
      await flush();
      expect(unread.getSnapshot()).toMatchObject({
        unreadMessages: 1,
        capped: false,
        loading: false,
      });

      // Trigger a silent refresh (loading stays false, activeToken !== null).
      client.emit("connectionState", "connected");
      expect(unreadCalls).toBe(2);
      expect(unread.getSnapshot().loading).toBe(false);

      // Outgoing or system message arrives while silent refresh is still in flight.
      client.emit(
        "message",
        makeMessage(60, {
          channelId: "c-other",
          senderId: kind === "outgoing" ? "alice" : "bob",
          type: kind === "outgoing" ? "text" : "system",
        }),
      );

      // Pending silent refresh transitions to capped with stale count 1.
      silentRefresh.resolve({
        unreadChannels: 1,
        unreadMessages: 1,
        capped: true,
      });
      await flush();

      // Must have issued a 3rd trailing request reconciling to 0!
      expect(unreadCalls).toBe(3);
      expect(unread.getSnapshot().unreadMessages).toBe(0);
      unread.destroy();
    }

    // 3. Duplicate live message after 200 intervening outgoing messages must NOT increment unread to 2.
    {
      const client = new FakeChatClient("alice");
      let listCalls = 0;
      client.answerListChannels = async () => {
        listCalls += 1;
        return {
          channels: [
            makeSummary("c-1", {
              lastMessage: makeMessage(listCalls === 1 ? 19 : 220, {
                channelId: "c-1",
                senderId: "alice",
              }),
              lastReadMsgId: 19,
              unreadCount: listCalls === 1 ? 0 : 1,
            }),
          ],
          nextCursor: null,
        };
      };
      const list = createChannelListController(client, {
        refreshDebounceMs: 0,
      });
      await flush();

      // Incoming msg 20 -> unread becomes 1.
      client.emit(
        "message",
        makeMessage(20, { channelId: "c-1", senderId: "bob" }),
      );
      expect(list.getSnapshot().channels[0]!.unreadCount).toBe(1);

      // 200 outgoing messages evict 20 from seenMsgIds.
      for (let id = 21; id <= 220; id++) {
        client.emit(
          "message",
          makeMessage(id, { channelId: "c-1", senderId: "alice" }),
        );
      }

      // Duplicate incoming msg 20 must NOT bump unread to 2.
      client.emit(
        "message",
        makeMessage(20, { channelId: "c-1", senderId: "bob" }),
      );
      expect(list.getSnapshot().channels[0]!.unreadCount).toBe(1);
      await flush();
      expect(list.getSnapshot().channels[0]!.unreadCount).toBe(1);
      list.destroy();
    }
  });
});
