import React, { act } from "react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create, type ReactTestRenderer } from "react-test-renderer";
import {
  AuthError,
  type ChannelListPage,
  type ChannelSummary,
  type UnreadSummary,
} from "@kithwire/chat-core";
import {
  deferred,
  FakeChatClient,
  flush,
  makeMessage,
} from "@kithwire/chat-core/testing";
import { KithwireChannelList } from "../components/KithwireChannelList";
import { useChannels, type UseChannelsResult } from "../hooks/useChannels";
import {
  useTotalUnreadCount,
  type UseTotalUnreadCountResult,
} from "../hooks/useTotalUnreadCount";
import { ChatProvider } from "../providers/ChatProvider";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { StandardThemes } from "../theme/standard";
import {
  byTestId,
  flatStyle,
  hostNodes,
  isHost,
  visibleTexts,
} from "./helpers/queries";

// Render FlatList items, headers, footers, empty state, and keep FlatList props
// (onEndReached, refreshControl) inspectable on the host node.
vi.mock("react-native", async (importOriginal) => {
  const mod = await importOriginal<Record<string, unknown>>();
  const renderSlot = (slot: unknown) => {
    if (!slot) return null;
    if (typeof slot === "function") return React.createElement(slot as any);
    return slot as React.ReactNode;
  };
  const FlatList = (props: Record<string, any>) => {
    const items = Array.isArray(props.data) ? props.data : [];
    return React.createElement(
      "FlatList",
      props,
      renderSlot(props.ListHeaderComponent),
      items.length === 0
        ? renderSlot(props.ListEmptyComponent)
        : items.map((item: unknown, index: number) =>
            React.createElement(
              React.Fragment,
              {
                key: props.keyExtractor
                  ? props.keyExtractor(item, index)
                  : String(index),
              },
              props.renderItem({ item, index, separators: {} }),
            ),
          ),
      renderSlot(props.ListFooterComponent),
    );
  };
  return { ...mod, FlatList };
});

function makeSummary(
  id: string,
  overrides: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    type: "direct",
    status: "active",
    participants: [
      {
        userId: "alice",
        role: "member",
        metadata: {},
        joinedAt: "2026-09-19T00:00:00.000Z",
        isOnline: true,
        isAgent: false,
        nickname: "Alice",
      },
      {
        userId: "bob",
        role: "member",
        metadata: {},
        joinedAt: "2026-09-19T00:00:00.000Z",
        isOnline: false,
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
  };
}

let renderer: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await act(async () => {
    renderer?.unmount();
    renderer = undefined;
  });
  vi.unstubAllGlobals();
});

async function mount(element: React.ReactElement) {
  await act(async () => {
    renderer = create(element);
    await flush();
  });
  return renderer!;
}

describe("useChannels", () => {
  it("loads channels, applies live message reorder + unread increment, clears on read, paginates, and unsubscribes", async () => {
    const client = new FakeChatClient("alice");
    const c1 = makeSummary("c-1", {
      metadata: { name: "First" },
      lastActivityAt: "2026-09-19T00:02:00.000Z",
      unreadCount: 2,
    });
    const c2 = makeSummary("c-2", {
      metadata: { name: "Second" },
      lastActivityAt: "2026-09-19T00:01:00.000Z",
      unreadCount: 0,
    });
    const c3 = makeSummary("c-3", {
      metadata: { name: "Third" },
      lastActivityAt: "2026-09-19T00:00:30.000Z",
      unreadCount: 0,
    });

    client.answerListChannels = async (params) => {
      if (params?.cursor === "cursor-2") {
        return { channels: [c3], nextCursor: null };
      }
      return { channels: [c1, c2], nextCursor: "cursor-2" };
    };

    let current!: UseChannelsResult;
    function Probe() {
      current = useChannels({
        status: "active",
        type: "direct",
        limit: 2,
        refreshDebounceMs: 0,
      });
      return null;
    }

    await mount(
      <ChatProvider client={client} userId="alice">
        <Probe />
      </ChatProvider>,
    );

    expect(current.loading).toBe(false);
    expect(current.error).toBeNull();
    expect(current.hasMore).toBe(true);
    expect(current.channels.map((c) => c.id)).toEqual(["c-1", "c-2"]);
    expect(client.sent.find((s) => s.type === "list.channels")).toMatchObject({
      type: "list.channels",
      params: { status: "active", type: "direct", limit: 2 },
    });

    // Live message on c-2 bumps it to the top and increments unread.
    await act(async () => {
      client.emit(
        "message",
        makeMessage(50, {
          channelId: "c-2",
          senderId: "bob",
          content: "Hey there",
          createdAt: "2026-09-19T00:05:00.000Z",
        }),
      );
    });
    expect(current.channels.map((c) => c.id)).toEqual(["c-2", "c-1"]);
    expect(current.channels[0]!.unreadCount).toBe(1);
    expect(current.channels[0]!.lastMessage?.content).toBe("Hey there");

    // Current user reading clears unread count.
    await act(async () => {
      client.emit("read", "c-2", "alice", 50);
    });
    expect(current.channels[0]!.unreadCount).toBe(0);

    // Load next page.
    await act(async () => {
      await current.loadMore();
    });
    expect(current.channels.map((c) => c.id)).toEqual(["c-2", "c-1", "c-3"]);
    expect(current.hasMore).toBe(false);
    expect(current.loadingMore).toBe(false);

    // Unmount releases subscriptions.
    await act(async () => {
      renderer?.unmount();
      renderer = undefined;
    });
    expect(client.subscribers("message")).toBe(0);
    expect(client.subscribers("read")).toBe(0);
  });

  it("resets on identity switch, provider user switch, and unauthorized without leaking prior channels", async () => {
    const client = new FakeChatClient("alice");
    const bobPage = deferred<ChannelListPage>();
    let phase: "alice" | "bob-switched" | "carol" = "alice";
    client.answerListChannels = async () => {
      if (phase === "alice") {
        return {
          channels: [
            makeSummary("alice-ch", { metadata: { name: "Alice Room" } }),
          ],
          nextCursor: null,
        };
      }
      if (phase === "bob-switched") {
        return bobPage.promise;
      }
      return {
        channels: [
          makeSummary("carol-ch", { metadata: { name: "Carol Room" } }),
        ],
        nextCursor: null,
      };
    };

    const snapshots: Array<{ user: string; ids: string[]; loading: boolean }> =
      [];
    let current!: UseChannelsResult;
    function Probe({ user }: { user: string }) {
      current = useChannels({ refreshDebounceMs: 0 });
      snapshots.push({
        user,
        ids: current.channels.map((c) => c.id),
        loading: current.loading,
      });
      return null;
    }

    const tree = (user: string) => (
      <ChatProvider client={client} userId={user}>
        <Probe user={user} />
      </ChatProvider>
    );

    await mount(tree("alice"));
    expect(current.channels.map((c) => c.id)).toEqual(["alice-ch"]);

    // Client-driven identity switch clears immediately and loads Bob's channels.
    phase = "bob-switched";
    client.userId = "bob";
    await act(async () => {
      client.emit("identityReset", "switched");
    });
    expect(current.channels).toEqual([]);
    expect(current.loading).toBe(true);

    await act(async () => {
      bobPage.resolve({
        channels: [makeSummary("bob-ch", { metadata: { name: "Bob Room" } })],
        nextCursor: null,
      });
      await flush();
    });
    expect(current.channels.map((c) => c.id)).toEqual(["bob-ch"]);

    // Unauthorized clears channels and reports AuthError without re-requesting.
    const callsBefore = client.sent.filter(
      (s) => s.type === "list.channels",
    ).length;
    await act(async () => {
      client.emit("identityReset", "unauthorized");
      await flush();
    });
    expect(current.channels).toEqual([]);
    expect(current.error).toBeInstanceOf(AuthError);
    expect(client.sent.filter((s) => s.type === "list.channels").length).toBe(
      callsBefore,
    );

    // Provider userId prop switch never renders prior user's channels for the new user.
    phase = "carol";
    client.userId = "carol";
    snapshots.length = 0;
    await act(async () => {
      renderer!.update(tree("carol"));
      await flush();
    });
    for (const snap of snapshots) {
      expect(snap.ids).not.toContain("bob-ch");
      expect(snap.ids).not.toContain("alice-ch");
    }
    expect(current.channels.map((c) => c.id)).toEqual(["carol-ch"]);
  });
});

describe("useTotalUnreadCount", () => {
  it("loads total unread counts, refreshes on live events, and resets on identity changes", async () => {
    const client = new FakeChatClient("alice");
    let summary: UnreadSummary = {
      unreadChannels: 2,
      unreadMessages: 5,
      capped: false,
    };
    client.answerUnreadSummary = async () => summary;

    let current!: UseTotalUnreadCountResult;
    function Probe() {
      current = useTotalUnreadCount({
        status: "active",
        refreshDebounceMs: 0,
      });
      return null;
    }

    await mount(
      <ChatProvider client={client} userId="alice">
        <Probe />
      </ChatProvider>,
    );

    expect(current).toMatchObject({
      unreadChannels: 2,
      unreadMessages: 5,
      capped: false,
      loading: false,
      error: null,
    });

    // Incoming message from Bob triggers summary refresh.
    summary = { unreadChannels: 3, unreadMessages: 6, capped: false };
    await act(async () => {
      client.emit(
        "message",
        makeMessage(99, { channelId: "c-9", senderId: "bob", content: "hi" }),
      );
      await flush();
    });
    expect(current.unreadChannels).toBe(3);
    expect(current.unreadMessages).toBe(6);

    // Read update by Alice clears unread counts on refresh.
    summary = { unreadChannels: 0, unreadMessages: 0, capped: false };
    await act(async () => {
      client.emit("read", "c-9", "alice", 99);
      await flush();
    });
    expect(current.unreadChannels).toBe(0);
    expect(current.unreadMessages).toBe(0);

    // Unauthorized sets AuthError and zeroes counts without another fetch.
    const callsBefore = client.sent.filter(
      (s) => s.type === "get.unread.summary",
    ).length;
    await act(async () => {
      client.emit("identityReset", "unauthorized");
      await flush();
    });
    expect(current.unreadChannels).toBe(0);
    expect(current.unreadMessages).toBe(0);
    expect(current.error).toBeInstanceOf(AuthError);
    expect(
      client.sent.filter((s) => s.type === "get.unread.summary").length,
    ).toBe(callsBefore);
  });
});

describe("<KithwireChannelList>", () => {
  it("renders loading, rows with avatar/title/preview/unread/99+, accessibility, selection highlight, and live updates", async () => {
    const client = new FakeChatClient("alice");
    const firstPage = deferred<ChannelListPage>();
    client.answerListChannels = () => firstPage.promise;
    const onSelect = vi.fn();

    const tree = (selectedChannelId?: string) => (
      <KithwireChatProvider
        client={client}
        userId="alice"
        theme={StandardThemes.light}
      >
        <KithwireChannelList
          selectedChannelId={selectedChannelId}
          onSelectChannel={onSelect}
        />
      </KithwireChatProvider>
    );

    const r = await mount(tree("c-1"));
    expect(byTestId(r.root, "channel-list-loading")).toBeDefined();

    const ch1 = makeSummary("c-1", {
      metadata: { name: "Design Team" },
      lastActivityAt: "2026-09-19T12:00:00.000Z",
      unreadCount: 3,
      participants: [
        {
          userId: "alice",
          role: "member",
          metadata: {},
          joinedAt: "2026-09-19T00:00:00.000Z",
          isOnline: true,
          isAgent: false,
          nickname: "Alice",
        },
        {
          userId: "bob",
          role: "member",
          metadata: {},
          joinedAt: "2026-09-19T00:00:00.000Z",
          isOnline: true,
          isAgent: false,
          nickname: "Bob",
          profileUrl: "https://cdn.example/bob.png",
        },
      ],
      lastMessage: makeMessage(10, {
        channelId: "c-1",
        senderId: "bob",
        content: "Ship it!",
        createdAt: "2026-09-19T12:00:00.000Z",
      }),
    });
    const ch2 = makeSummary("c-2", {
      metadata: { title: "Billing" },
      lastActivityAt: "2026-09-19T11:00:00.000Z",
      unreadCount: 99,
      unreadCountCapped: true,
      lastMessage: makeMessage(11, {
        channelId: "c-2",
        senderId: "bob",
        type: "file",
        content: "",
        attachments: [
          {
            id: 1,
            storageKey: "k",
            fileName: "invoice.pdf",
            mimeType: "application/pdf",
            fileSize: 512,
          },
        ],
        createdAt: "2026-09-19T11:00:00.000Z",
      }),
    });
    const ch3 = makeSummary("c-3", {
      metadata: {},
      type: "support",
      participants: [],
      participantCount: 0,
      lastActivityAt: "2026-09-19T10:00:00.000Z",
      unreadCount: 0,
      lastMessage: makeMessage(12, {
        channelId: "c-3",
        senderId: "bob",
        content: "",
        isDeleted: true,
        createdAt: "2026-09-19T10:00:00.000Z",
      }),
    });

    await act(async () => {
      firstPage.resolve({ channels: [ch1, ch2, ch3], nextCursor: null });
      await flush();
    });

    const row1 = byTestId(r.root, "channel-row-c-1");
    const row2 = byTestId(r.root, "channel-row-c-2");
    const row3 = byTestId(r.root, "channel-row-c-3");

    // Titles & previews
    expect(visibleTexts(row1)).toContain("Design Team");
    expect(visibleTexts(row1)).toContain("Ship it!");
    expect(visibleTexts(row1)).toContain("3");
    expect(visibleTexts(row2)).toContain("Billing");
    expect(visibleTexts(row2)).toContain("invoice.pdf");
    expect(visibleTexts(row2)).toContain("99+");
    expect(visibleTexts(row3)).toContain("support");
    expect(visibleTexts(row3)).toContain("Message deleted");

    // Avatar renders image when peer has profileUrl, initials otherwise
    expect(
      hostNodes(row1).some(
        (n) => isHost(n, "Image") && n.props.testID === "avatar-image",
      ),
    ).toBe(true);
    expect(
      hostNodes(row2).some((n) => n.props.testID === "avatar-initials"),
    ).toBe(true);

    // Accessibility & >= 44pt touch target & Standard theme active highlight
    expect(row1.props.accessibilityRole).toBe("button");
    expect(row1.props.accessibilityState).toEqual({ selected: true });
    expect(row1.props.accessibilityLabel).toContain("Design Team");
    expect(row1.props.accessibilityLabel).toContain("Ship it!");
    expect(row1.props.accessibilityLabel).toContain("3 unread messages");
    expect(row2.props.accessibilityState).toEqual({ selected: false });
    expect(row2.props.accessibilityLabel).toContain("99+ unread messages");
    const row1Style = flatStyle(row1.props.style);
    const row2Style = flatStyle(row2.props.style);
    expect(Number(row1Style.minHeight)).toBeGreaterThanOrEqual(44);
    expect(row1Style.backgroundColor).toBe(
      StandardThemes.light.palette.bubbleIncoming,
    );
    expect(row1Style.borderStartColor).toBe(
      StandardThemes.light.palette.primary,
    );
    expect(row2Style.backgroundColor).toBe(
      StandardThemes.light.palette.surface,
    );

    // Press invokes onSelectChannel
    act(() => {
      row2.props.onPress();
    });
    expect(onSelect).toHaveBeenCalledWith(ch2);

    // Live message on c-3 reorders it to the top and increments unread badge to 1.
    await act(async () => {
      client.emit(
        "message",
        makeMessage(55, {
          channelId: "c-3",
          senderId: "bob",
          content: "Urgent ping",
          createdAt: "2026-09-19T13:00:00.000Z",
        }),
      );
    });
    const orderedRowIds = hostNodes(r.root)
      .filter(
        (n) =>
          typeof n.props.testID === "string" &&
          n.props.testID.startsWith("channel-row-"),
      )
      .map((n) => n.props.testID);
    expect(orderedRowIds).toEqual([
      "channel-row-c-3",
      "channel-row-c-1",
      "channel-row-c-2",
    ]);
    expect(visibleTexts(byTestId(r.root, "channel-row-c-3"))).toContain("1");
    expect(visibleTexts(byTestId(r.root, "channel-row-c-3"))).toContain(
      "Urgent ping",
    );

    // Read clears unread badge on c-3.
    await act(async () => {
      client.emit("read", "c-3", "alice", 55);
    });
    expect(
      hostNodes(byTestId(r.root, "channel-row-c-3")).some(
        (n) => n.props.testID === "channel-unread-badge",
      ),
    ).toBe(false);
  });

  it("handles loadMore with footer indicator, pull-to-refresh, empty state, and error + retry", async () => {
    const client = new FakeChatClient("alice");
    const page2 = deferred<ChannelListPage>();
    let failFirst = true;
    client.answerListChannels = async (params) => {
      if (failFirst) throw new Error("Network down");
      if (params?.cursor === "p2") return page2.promise;
      return {
        channels: [makeSummary("c-1", { metadata: { name: "Alpha" } })],
        nextCursor: "p2",
      };
    };

    const r = await mount(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList
          ListHeaderComponent={<Text testID="custom-header">Inbox</Text>}
        />
      </KithwireChatProvider>,
    );

    // Error state shows Retry button; tapping Retry recovers.
    expect(byTestId(r.root, "channel-list-error")).toBeDefined();
    expect(visibleTexts(r.root)).toContain("Conversations couldn't be loaded");
    failFirst = false;
    await act(async () => {
      byTestId(r.root, "channel-list-retry").props.onPress();
      await flush();
    });
    expect(byTestId(r.root, "custom-header")).toBeDefined();
    expect(byTestId(r.root, "channel-row-c-1")).toBeDefined();

    // onEndReached triggers loadMore and shows footer indicator while in flight.
    const flatList = hostNodes(r.root).find((n) => isHost(n, "FlatList"))!;
    act(() => {
      flatList.props.onEndReached();
    });
    expect(byTestId(r.root, "channel-list-loading-more")).toBeDefined();

    await act(async () => {
      page2.resolve({
        channels: [
          makeSummary("c-2", {
            metadata: { name: "Beta" },
            lastActivityAt: "2026-09-19T00:00:10.000Z",
          }),
        ],
        nextCursor: null,
      });
      await flush();
    });
    expect(byTestId(r.root, "channel-row-c-2")).toBeDefined();
    expect(
      hostNodes(r.root).some(
        (n) => n.props.testID === "channel-list-loading-more",
      ),
    ).toBe(false);

    // Pull-to-refresh invokes refresh and renders empty state when list empties.
    client.answerListChannels = async () => ({
      channels: [],
      nextCursor: null,
    });
    const latestList = hostNodes(r.root).find((n) => isHost(n, "FlatList"))!;
    await act(async () => {
      latestList.props.refreshControl.props.onRefresh();
      await flush();
    });
    expect(byTestId(r.root, "channel-list-empty")).toBeDefined();
    expect(visibleTexts(r.root)).toContain("No conversations yet");
  });

  it("handles identity reset inside <KithwireChannelList>", async () => {
    const client = new FakeChatClient("alice");
    let user = "alice";
    client.answerListChannels = async () => ({
      channels: [
        makeSummary(`${user}-ch`, { metadata: { name: `${user} chat` } }),
      ],
      nextCursor: null,
    });

    const r = await mount(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );
    expect(visibleTexts(r.root)).toContain("alice chat");

    user = "bob";
    client.userId = "bob";
    await act(async () => {
      client.emit("identityReset", "switched");
      await flush();
    });
    expect(visibleTexts(r.root)).toContain("bob chat");
    expect(visibleTexts(r.root)).not.toContain("alice chat");

    await act(async () => {
      client.emit("identityReset", "unauthorized");
      await flush();
    });
    expect(byTestId(r.root, "channel-list-error")).toBeDefined();
    expect(visibleTexts(r.root)).toContain("Session ended. Sign in again.");
  });

  it("hides lastMessage preview and accessibilityLabel when metadata.visible_to excludes current user", async () => {
    const client = new FakeChatClient("alice");
    const hiddenChannel = makeSummary("c-hidden", {
      metadata: { name: "Private Notice" },
      lastActivityAt: "2026-09-19T10:00:00.000Z",
      lastMessage: makeMessage(40, {
        channelId: "c-hidden",
        senderId: "bob",
        content: "Bob-only secret note",
        metadata: { visible_to: ["bob"] },
        createdAt: "2026-09-19T11:00:00.000Z",
      }),
    });
    const visibleChannel = makeSummary("c-visible", {
      metadata: { name: "Shared Notice" },
      lastActivityAt: "2026-09-19T09:00:00.000Z",
      lastMessage: makeMessage(41, {
        channelId: "c-visible",
        senderId: "bob",
        content: "Visible to Alice",
        metadata: { visible_to: ["alice", "bob"] },
        createdAt: "2026-09-19T09:00:00.000Z",
      }),
    });
    client.answerListChannels = async () => ({
      channels: [hiddenChannel, visibleChannel],
      nextCursor: null,
    });

    const r = await mount(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    const hiddenRow = byTestId(r.root, "channel-row-c-hidden");
    const hiddenPreview = byTestId(r.root, "channel-preview-c-hidden");
    expect(visibleTexts(hiddenPreview)).toEqual([]);
    expect(visibleTexts(hiddenRow)).not.toContain("Bob-only secret note");
    expect(hiddenRow.props.accessibilityLabel).not.toContain(
      "Bob-only secret note",
    );
    expect(hiddenRow.props.accessibilityLabel).toContain("Private Notice");

    const visibleRow = byTestId(r.root, "channel-row-c-visible");
    expect(visibleTexts(visibleRow)).toContain("Visible to Alice");
    expect(visibleRow.props.accessibilityLabel).toContain("Visible to Alice");
  });

  it("uses canonical multi-peer titles (up to 3 peers + overflow) matching cross-SDK parity", async () => {
    const client = new FakeChatClient("alice");
    const mkPeer = (userId: string, nickname: string) => ({
      userId,
      role: "member",
      metadata: {},
      joinedAt: "2026-09-19T00:00:00.000Z",
      isOnline: false,
      isAgent: false,
      nickname,
    });

    const twoPeers = makeSummary("c-two", {
      metadata: {},
      participants: [
        mkPeer("alice", "Alice"),
        mkPeer("bob", "Bob"),
        mkPeer("carol", "Carol"),
      ],
      participantCount: 3,
      lastActivityAt: "2026-09-19T12:00:00.000Z",
    });
    const fiveMembers = makeSummary("c-overflow", {
      metadata: {},
      participants: [
        mkPeer("alice", "Alice"),
        mkPeer("bob", "Bob"),
        mkPeer("carol", "Carol"),
        mkPeer("dave", "Dave"),
        mkPeer("eve", "Eve"),
      ],
      participantCount: 5,
      lastActivityAt: "2026-09-19T11:00:00.000Z",
    });
    const truncatedMembers = makeSummary("c-trunc", {
      metadata: {},
      participants: [
        mkPeer("alice", "Alice"),
        mkPeer("bob", "Bob"),
        mkPeer("carol", "Carol"),
        mkPeer("dave", "Dave"),
      ],
      participantCount: 7,
      lastActivityAt: "2026-09-19T10:00:00.000Z",
    });

    client.answerListChannels = async () => ({
      channels: [twoPeers, fiveMembers, truncatedMembers],
      nextCursor: null,
    });

    const r = await mount(
      <KithwireChatProvider
        client={client}
        userId="alice"
        resolveUserName={(id) => (id === "bob" ? "Bobby" : undefined)}
      >
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    expect(visibleTexts(byTestId(r.root, "channel-title-c-two"))).toEqual([
      "Bobby, Carol",
    ]);
    expect(visibleTexts(byTestId(r.root, "channel-title-c-overflow"))).toEqual([
      "Bobby, Carol, Dave +1",
    ]);
    expect(visibleTexts(byTestId(r.root, "channel-title-c-trunc"))).toEqual([
      "Bobby, Carol, Dave +3",
    ]);
  });

  it("shows inline error + retry when rows exist, suspends onEndReached while errored, and recovers on retry", async () => {
    const client = new FakeChatClient("alice");
    let failPage2 = true;
    let failRefresh = false;
    client.answerListChannels = async (params) => {
      if (params?.cursor === "p2") {
        if (failPage2) throw new Error("Transient page 2 error");
        return {
          channels: [
            makeSummary("c-2", {
              metadata: { name: "Beta" },
              lastActivityAt: "2026-09-19T00:00:10.000Z",
            }),
          ],
          nextCursor: null,
        };
      }
      if (failRefresh) throw new Error("Transient refresh error");
      return {
        channels: [makeSummary("c-1", { metadata: { name: "Alpha" } })],
        nextCursor: "p2",
      };
    };

    const r = await mount(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );
    expect(byTestId(r.root, "channel-row-c-1")).toBeDefined();

    // First onEndReached fails: existing rows remain and inline error + retry appear.
    const flatList = hostNodes(r.root).find((n) => isHost(n, "FlatList"))!;
    await act(async () => {
      flatList.props.onEndReached();
      await flush();
    });
    expect(byTestId(r.root, "channel-row-c-1")).toBeDefined();
    expect(byTestId(r.root, "channel-list-inline-error")).toBeDefined();
    expect(byTestId(r.root, "channel-list-inline-retry")).toBeDefined();

    // Subsequent onEndReached calls while errored are suspended (no retry spam).
    const callsAfterFailure = client.sent.filter(
      (s) => s.type === "list.channels",
    ).length;
    await act(async () => {
      hostNodes(r.root)
        .find((n) => isHost(n, "FlatList"))!
        .props.onEndReached();
      hostNodes(r.root)
        .find((n) => isHost(n, "FlatList"))!
        .props.onEndReached();
      await flush();
    });
    expect(client.sent.filter((s) => s.type === "list.channels").length).toBe(
      callsAfterFailure,
    );

    // Tapping inline Retry retries loadMore and appends page 2.
    failPage2 = false;
    await act(async () => {
      byTestId(r.root, "channel-list-inline-retry").props.onPress();
      await flush();
    });
    expect(byTestId(r.root, "channel-row-c-1")).toBeDefined();
    expect(byTestId(r.root, "channel-row-c-2")).toBeDefined();
    expect(
      hostNodes(r.root).some(
        (n) => n.props.testID === "channel-list-inline-error",
      ),
    ).toBe(false);

    // Pull-to-refresh failure when rows exist also shows inline error and recovers on Retry.
    failRefresh = true;
    await act(async () => {
      hostNodes(r.root)
        .find((n) => isHost(n, "FlatList"))!
        .props.refreshControl.props.onRefresh();
      await flush();
    });
    expect(byTestId(r.root, "channel-row-c-1")).toBeDefined();
    expect(byTestId(r.root, "channel-list-inline-error")).toBeDefined();

    failRefresh = false;
    await act(async () => {
      byTestId(r.root, "channel-list-inline-retry").props.onPress();
      await flush();
    });
    expect(
      hostNodes(r.root).some(
        (n) => n.props.testID === "channel-list-inline-error",
      ),
    ).toBe(false);
  });
});
