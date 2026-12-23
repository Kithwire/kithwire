// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { KithwireChannelList } from "../components/channel-list";
import { useChannels } from "../hooks/useChannels";
import { useTotalUnreadCount } from "../hooks/useTotalUnreadCount";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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
        joinedAt: "2026-10-01T00:00:00.000Z",
        isOnline: true,
        isAgent: false,
        nickname: "Alice",
      },
      {
        userId: "bob",
        role: "member",
        metadata: {},
        joinedAt: "2026-10-01T00:00:00.000Z",
        isOnline: false,
        isAgent: false,
        nickname: "Bob",
      },
    ],
    participantCount: 2,
    metadata: {},
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    lastActivityAt: "2026-10-02T10:00:00.000Z",
    unreadCount: 0,
    unreadCountCapped: false,
    myCapabilities: ["channel.read", "channel.list", "message.send"],
    ...overrides,
  };
}

describe("KithwireChannelList", () => {
  it("loads channels, resolves titles/avatars/previews, and displays unread badges including 99+", async () => {
    const client = new FakeChatClient("alice");
    const page = deferred<ChannelListPage>();
    client.answerListChannels = () => page.promise;

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList
          selectedChannelId="c-1"
          ariaLabel="Inbox"
          renderHeader={() => <h2>Messages</h2>}
        />
      </KithwireChatProvider>,
    );

    expect(screen.getByTestId("channel-list-loading")).toBeTruthy();
    expect(screen.getByText("Messages")).toBeTruthy();

    await act(async () => {
      page.resolve({
        channels: [
          makeSummary("c-1", {
            metadata: { name: "Design Team" },
            lastActivityAt: "2026-10-02T12:00:00.000Z",
            lastMessage: makeMessage(10, {
              channelId: "c-1",
              senderId: "bob",
              content: "Ready for review",
              createdAt: "2026-10-02T12:00:00.000Z",
            }),
            unreadCount: 3,
            unreadCountCapped: false,
          }),
          makeSummary("c-2", {
            metadata: { title: "Support Desk" },
            lastActivityAt: "2026-10-02T11:30:00.000Z",
            lastMessage: makeMessage(20, {
              channelId: "c-2",
              senderId: "bob",
              type: "file",
              content: "",
              createdAt: "2026-10-02T11:30:00.000Z",
              attachments: [
                {
                  id: 1,
                  storageKey: "img",
                  fileName: "screen.png",
                  mimeType: "image/png",
                  fileSize: 512,
                },
              ],
            }),
            unreadCount: 99,
            unreadCountCapped: true,
          }),
          makeSummary("c-3", {
            lastActivityAt: "2026-10-02T11:00:00.000Z",
            participants: [
              {
                userId: "alice",
                role: "member",
                metadata: {},
                joinedAt: "2026-10-01T00:00:00.000Z",
                isOnline: true,
                isAgent: false,
              },
              {
                userId: "carol",
                role: "member",
                metadata: {},
                joinedAt: "2026-10-01T00:00:00.000Z",
                isOnline: true,
                isAgent: false,
                nickname: "Carol",
                profileUrl: "https://cdn.example/carol.png",
              },
            ],
            lastMessage: makeMessage(30, {
              channelId: "c-3",
              senderId: "carol",
              content: "old",
              isDeleted: true,
              createdAt: "2026-10-02T11:00:00.000Z",
            }),
          }),
          makeSummary("c-4", {
            type: "support",
            participants: [],
            lastActivityAt: "2026-10-02T10:00:00.000Z",
            lastMessage: undefined,
          }),
          makeSummary("c-5", {
            lastActivityAt: "2026-10-02T09:00:00.000Z",
            participants: [
              {
                userId: "alice",
                role: "member",
                metadata: {},
                joinedAt: "2026-10-01T00:00:00.000Z",
                isOnline: true,
                isAgent: false,
              },
              {
                userId: "dave",
                role: "member",
                metadata: {},
                joinedAt: "2026-10-01T00:00:00.000Z",
                isOnline: false,
                isAgent: false,
              },
            ],
            lastMessage: makeMessage(40, {
              channelId: "c-5",
              senderId: "dave",
              type: "file",
              content: "",
              createdAt: "2026-10-02T09:00:00.000Z",
              attachments: [
                {
                  id: 2,
                  storageKey: "doc",
                  fileName: "invoice.pdf",
                  mimeType: "application/pdf",
                  fileSize: 2048,
                },
              ],
            }),
          }),
          makeSummary("c-6", {
            metadata: { name: "Clips" },
            lastActivityAt: "2026-10-02T08:00:00.000Z",
            lastMessage: makeMessage(50, {
              channelId: "c-6",
              senderId: "bob",
              type: "file",
              content: "",
              createdAt: "2026-10-02T08:00:00.000Z",
              attachments: [
                {
                  id: 3,
                  storageKey: "vid",
                  fileName: "demo.mp4",
                  mimeType: "video/mp4",
                  fileSize: 4096,
                },
              ],
            }),
          }),
        ],
        nextCursor: null,
      });
      await flush();
    });

    const listbox = screen.getByRole("listbox", { name: "Inbox" });
    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(6);

    // c-1: metadata.name, selected, unread=3
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    expect(within(options[0]!).getByText("Design Team")).toBeTruthy();
    expect(within(options[0]!).getByText("Ready for review")).toBeTruthy();
    expect(
      within(options[0]!).getByTestId("channel-list-unread").textContent,
    ).toBe("3");

    // c-2: metadata.title, photo preview, 99+ capped unread
    expect(options[1]!.getAttribute("aria-selected")).toBe("false");
    expect(within(options[1]!).getByText("Support Desk")).toBeTruthy();
    expect(within(options[1]!).getByText("Photo")).toBeTruthy();
    const cappedBadge = within(options[1]!).getByTestId("channel-list-unread");
    expect(cappedBadge.textContent).toBe("99+");
    expect(cappedBadge.getAttribute("aria-label")).toBeNull();
    expect(cappedBadge.getAttribute("aria-hidden")).toBe("true");
    expect(options[1]!.getAttribute("aria-label")).toContain(
      "More than 99 unread messages",
    );

    // c-3: peer nickname, profileUrl img avatar, deleted message preview, no unread badge
    expect(within(options[2]!).getByText("Carol")).toBeTruthy();
    expect(within(options[2]!).getByText("Message deleted")).toBeTruthy();
    const img = within(options[2]!).getByRole("img", { name: "Carol" });
    expect(img.getAttribute("src")).toBe("https://cdn.example/carol.png");
    expect(within(options[2]!).queryByTestId("channel-list-unread")).toBeNull();

    // c-4: channel type fallback & "No messages yet"
    expect(within(options[3]!).getByText("support")).toBeTruthy();
    expect(within(options[3]!).getByText("No messages yet")).toBeTruthy();

    // c-5: peer userId fallback & document fileName preview
    expect(within(options[4]!).getByText("dave")).toBeTruthy();
    expect(within(options[4]!).getByText("invoice.pdf")).toBeTruthy();

    // c-6: video preview
    expect(within(options[5]!).getByText("Video")).toBeTruthy();
  });

  it("reorders channels and increments unread on live message, then clears badge on read", async () => {
    const client = new FakeChatClient("alice");
    client.answerListChannels = async () => ({
      channels: [
        makeSummary("c-1", {
          metadata: { name: "Alpha" },
          lastActivityAt: "2026-10-02T12:00:00.000Z",
          lastMessage: makeMessage(10, {
            channelId: "c-1",
            senderId: "bob",
            content: "First",
            createdAt: "2026-10-02T12:00:00.000Z",
          }),
          unreadCount: 0,
        }),
        makeSummary("c-2", {
          metadata: { name: "Beta" },
          lastActivityAt: "2026-10-02T11:00:00.000Z",
          lastMessage: makeMessage(5, {
            channelId: "c-2",
            senderId: "bob",
            content: "Older",
            createdAt: "2026-10-02T11:00:00.000Z",
          }),
          unreadCount: 1,
        }),
      ],
      nextCursor: null,
    });

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    await screen.findByRole("listbox");
    const titles = () =>
      screen
        .getAllByTestId("channel-list-title")
        .map((node) => node.textContent);
    expect(titles()).toEqual(["Alpha", "Beta"]);

    // Live message on c-2 bumps Beta above Alpha and increments unread 1 -> 2.
    await act(async () => {
      client.emit(
        "message",
        makeMessage(25, {
          channelId: "c-2",
          senderId: "bob",
          content: "Just arrived",
          createdAt: "2026-10-02T13:00:00.000Z",
        }),
      );
    });

    expect(titles()).toEqual(["Beta", "Alpha"]);
    const betaRow = screen.getByTestId("channel-list-item-c-2");
    expect(within(betaRow).getByText("Just arrived")).toBeTruthy();
    expect(within(betaRow).getByTestId("channel-list-unread").textContent).toBe(
      "2",
    );

    // Read update for alice clears Beta's unread badge.
    await act(async () => {
      client.emit("read", "c-2", "alice", 25);
    });

    expect(within(betaRow).queryByTestId("channel-list-unread")).toBeNull();
  });

  it("supports click selection and full keyboard listbox navigation (ArrowDown, ArrowUp, Home, End, Enter, Space)", async () => {
    const user = userEvent.setup();
    const client = new FakeChatClient("alice");
    const onSelect = vi.fn();
    client.answerListChannels = async () => ({
      channels: [
        makeSummary("c-1", {
          metadata: { name: "One" },
          lastActivityAt: "2026-10-02T12:00:00.000Z",
        }),
        makeSummary("c-2", {
          metadata: { name: "Two" },
          lastActivityAt: "2026-10-02T11:00:00.000Z",
        }),
        makeSummary("c-3", {
          metadata: { name: "Three" },
          lastActivityAt: "2026-10-02T10:00:00.000Z",
        }),
      ],
      nextCursor: null,
    });

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList
          selectedChannelId="c-1"
          onSelectChannel={onSelect}
        />
      </KithwireChatProvider>,
    );

    const options = await screen.findAllByRole("option");
    expect(options[0]!.tabIndex).toBe(0);
    expect(options[1]!.tabIndex).toBe(-1);
    expect(options[2]!.tabIndex).toBe(-1);

    // Click selects second row
    await user.click(options[1]!);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]![0].id).toBe("c-2");

    // Focus first row and navigate via keyboard
    options[0]!.focus();
    expect(document.activeElement).toBe(options[0]);

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(options[1]);

    await user.keyboard("{End}");
    expect(document.activeElement).toBe(options[2]);

    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect.mock.calls[1]![0].id).toBe("c-3");

    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(options[1]);

    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(options[0]);

    await user.keyboard(" ");
    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(onSelect.mock.calls[2]![0].id).toBe("c-1");
  });

  it("supports custom renderItem while preserving option semantics", async () => {
    const user = userEvent.setup();
    const client = new FakeChatClient("alice");
    const onSelect = vi.fn();
    client.answerListChannels = async () => ({
      channels: [makeSummary("c-1", { metadata: { name: "Custom" } })],
      nextCursor: null,
    });

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList
          selectedChannelId="c-1"
          onSelectChannel={onSelect}
          renderItem={(ch, { selected, onSelect: pick }) => (
            <button type="button" onClick={pick}>
              {`${ch.metadata["name"]} (${selected ? "active" : "idle"})`}
            </button>
          )}
        />
      </KithwireChatProvider>,
    );

    const option = await screen.findByRole("option");
    expect(option.getAttribute("aria-selected")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Custom (active)" }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect.mock.calls[0]![0].id).toBe("c-1");
  });

  it("loads additional pages via Load more and forwards filter params", async () => {
    const user = userEvent.setup();
    const client = new FakeChatClient("alice");
    client.answerListChannels = async (params) => {
      if (params?.cursor === "cursor-2") {
        return {
          channels: [
            makeSummary("c-3", {
              metadata: { name: "Third" },
              lastActivityAt: "2026-10-02T09:00:00.000Z",
            }),
          ],
          nextCursor: null,
        };
      }
      return {
        channels: [
          makeSummary("c-1", {
            metadata: { name: "First" },
            lastActivityAt: "2026-10-02T12:00:00.000Z",
          }),
          makeSummary("c-2", {
            metadata: { name: "Second" },
            lastActivityAt: "2026-10-02T11:00:00.000Z",
          }),
        ],
        nextCursor: "cursor-2",
      };
    };

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList status="active" type="direct" limit={2} />
      </KithwireChatProvider>,
    );

    const loadMoreBtn = await screen.findByRole("button", {
      name: "Load more",
    });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(
      client.sent.filter((entry) => entry.type === "list.channels"),
    ).toEqual([
      {
        type: "list.channels",
        params: { status: "active", type: "direct", limit: 2 },
      },
    ]);

    await user.click(loadMoreBtn);

    await waitFor(() => {
      expect(screen.getAllByRole("option")).toHaveLength(3);
    });
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(
      client.sent.filter((entry) => entry.type === "list.channels")[1],
    ).toEqual({
      type: "list.channels",
      params: {
        status: "active",
        type: "direct",
        limit: 2,
        cursor: "cursor-2",
      },
    });
  });

  it("shows error state with working Retry button", async () => {
    const user = userEvent.setup();
    const client = new FakeChatClient("alice");
    let fail = true;
    client.answerListChannels = async () => {
      if (fail) throw new Error("network down");
      return {
        channels: [makeSummary("c-1", { metadata: { name: "Recovered" } })],
        nextCursor: null,
      };
    };

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Conversations couldn't be loaded");

    fail = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Recovered")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders default and custom empty states", async () => {
    const client = new FakeChatClient("alice");
    client.answerListChannels = async () => ({
      channels: [],
      nextCursor: null,
    });

    const { rerender } = render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    expect(await screen.findByTestId("channel-list-empty")).toBeTruthy();
    expect(screen.getByText("No conversations yet")).toBeTruthy();

    rerender(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList renderEmpty={() => <span>Inbox zero</span>} />
      </KithwireChatProvider>,
    );

    expect(screen.getByText("Inbox zero")).toBeTruthy();
  });

  it("hides lastMessage preview and aria-label when metadata.visible_to excludes current user", async () => {
    const client = new FakeChatClient("alice");
    client.answerListChannels = async () => ({
      channels: [
        makeSummary("c-secret-text", {
          metadata: { name: "Private Text" },
          lastActivityAt: "2026-10-02T12:00:00.000Z",
          lastMessage: makeMessage(11, {
            channelId: "c-secret-text",
            senderId: "bob",
            content: "Top secret salary note",
            metadata: { visible_to: ["bob"] },
            createdAt: "2026-10-02T12:00:00.000Z",
          }),
        }),
        makeSummary("c-secret-file", {
          metadata: { name: "Private File" },
          lastActivityAt: "2026-10-02T11:30:00.000Z",
          lastMessage: makeMessage(12, {
            channelId: "c-secret-file",
            senderId: "bob",
            type: "file",
            content: "",
            metadata: { visible_to: ["bob"] },
            createdAt: "2026-10-02T11:30:00.000Z",
            attachments: [
              {
                id: 9,
                storageKey: "secret",
                fileName: "confidential-plan.pdf",
                mimeType: "application/pdf",
                fileSize: 1024,
              },
            ],
          }),
        }),
        makeSummary("c-secret-card", {
          metadata: { name: "Private Card" },
          lastActivityAt: "2026-10-02T11:00:00.000Z",
          lastMessage: makeMessage(13, {
            channelId: "c-secret-card",
            senderId: "bob",
            type: "custom",
            content: "",
            metadata: { visible_to: ["bob"], title: "Admin Approval Card" },
            createdAt: "2026-10-02T11:00:00.000Z",
          }),
        }),
        makeSummary("c-visible-text", {
          metadata: { name: "Visible Note" },
          lastActivityAt: "2026-10-02T10:00:00.000Z",
          lastMessage: makeMessage(14, {
            channelId: "c-visible-text",
            senderId: "bob",
            content: "Hello Alice",
            metadata: { visible_to: ["alice", "bob"] },
            createdAt: "2026-10-02T10:00:00.000Z",
          }),
        }),
      ],
      nextCursor: null,
    });

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(4);

    // Hidden text message
    expect(
      within(options[0]!).getByTestId("channel-list-preview").textContent,
    ).toBe("No messages yet");
    expect(options[0]!.getAttribute("aria-label")).not.toContain(
      "Top secret salary note",
    );

    // Hidden file attachment
    expect(
      within(options[1]!).getByTestId("channel-list-preview").textContent,
    ).toBe("No messages yet");
    expect(options[1]!.getAttribute("aria-label")).not.toContain(
      "confidential-plan.pdf",
    );

    // Hidden custom card title
    expect(
      within(options[2]!).getByTestId("channel-list-preview").textContent,
    ).toBe("No messages yet");
    expect(options[2]!.getAttribute("aria-label")).not.toContain(
      "Admin Approval Card",
    );

    // Visible message still renders normally
    expect(
      within(options[3]!).getByTestId("channel-list-preview").textContent,
    ).toBe("Hello Alice");
    expect(options[3]!.getAttribute("aria-label")).toContain("Hello Alice");
  });

  it("formats unnamed multi-member channel titles with comma-joined peer names and +N overflow", async () => {
    const client = new FakeChatClient("alice");
    const makeMember = (userId: string, nickname: string) => ({
      userId,
      role: "member" as const,
      metadata: {},
      joinedAt: "2026-10-01T00:00:00.000Z",
      isOnline: false,
      isAgent: false,
      nickname,
    });
    client.answerListChannels = async () => ({
      channels: [
        makeSummary("c-group-5", {
          type: "group",
          metadata: {},
          participants: [
            makeMember("alice", "Alice"),
            makeMember("bob", "Bob"),
            makeMember("carol", "Carol"),
            makeMember("dave", "Dave"),
            makeMember("erin", "Erin"),
          ],
          participantCount: 5,
          lastActivityAt: "2026-10-02T12:00:00.000Z",
        }),
        makeSummary("c-group-large", {
          type: "group",
          metadata: {},
          participants: [
            makeMember("alice", "Alice"),
            makeMember("bob", "Bob"),
            makeMember("carol", "Carol"),
            makeMember("dave", "Dave"),
          ],
          participantCount: 8,
          lastActivityAt: "2026-10-02T11:00:00.000Z",
        }),
      ],
      nextCursor: null,
    });

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    const titles = (await screen.findAllByTestId("channel-list-title")).map(
      (node) => node.textContent,
    );
    expect(titles).toEqual(["Bob, Carol, Dave +1", "Bob, Carol, Dave +4"]);
  });

  it("shows non-retryable session-ended alert on AuthError or unauthorized connection state", async () => {
    const client = new FakeChatClient("alice");
    client.answerListChannels = async () => {
      throw new AuthError("expired");
    };

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    const alert = await screen.findByTestId("channel-list-unauthorized");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Session ended. Sign in again.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("switches to non-retryable session-ended alert when connectionState becomes unauthorized", async () => {
    const client = new FakeChatClient("alice");
    client.answerListChannels = async () => ({
      channels: [makeSummary("c-1", { metadata: { name: "General" } })],
      nextCursor: null,
    });

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    expect(await screen.findByText("General")).toBeTruthy();

    await act(async () => {
      client.emit("connectionState", "unauthorized");
      await flush();
    });

    const alert = await screen.findByTestId("channel-list-unauthorized");
    expect(alert.textContent).toContain("Session ended. Sign in again.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText("General")).toBeNull();
  });

  it("shows inline error banner with working Retry when rows already exist", async () => {
    const user = userEvent.setup();
    const client = new FakeChatClient("alice");
    let failSecondPage = true;
    client.answerListChannels = async (params) => {
      if (params?.cursor === "cursor-2") {
        if (failSecondPage) throw new Error("page 2 failed");
        return {
          channels: [
            makeSummary("c-2", {
              metadata: { name: "Second" },
              lastActivityAt: "2026-10-02T11:00:00.000Z",
            }),
          ],
          nextCursor: null,
        };
      }
      return {
        channels: [
          makeSummary("c-1", {
            metadata: { name: "First" },
            lastActivityAt: "2026-10-02T12:00:00.000Z",
          }),
        ],
        nextCursor: "cursor-2",
      };
    };

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    expect(await screen.findByText("First")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Load more" }));

    const inlineError = await screen.findByTestId("channel-list-inline-error");
    expect(inlineError.getAttribute("role")).toBe("alert");
    expect(inlineError.textContent).toContain(
      "Conversations couldn't be loaded",
    );
    // Existing row remains rendered
    expect(screen.getByText("First")).toBeTruthy();

    failSecondPage = false;
    await user.click(
      within(inlineError).getByRole("button", { name: "Retry" }),
    );

    expect(await screen.findByText("Second")).toBeTruthy();
    expect(screen.queryByTestId("channel-list-inline-error")).toBeNull();
  });

  it("styles channel avatar as agent only for direct 1:1 agent channels, not multi-member groups", async () => {
    const client = new FakeChatClient("alice");
    const makeMember = (
      userId: string,
      nickname: string,
      isAgent: boolean,
    ) => ({
      userId,
      role: "member" as const,
      metadata: isAgent ? { agent: true } : {},
      joinedAt: "2026-10-01T00:00:00.000Z",
      isOnline: true,
      isAgent,
      nickname,
    });
    client.answerListChannels = async () => ({
      channels: [
        makeSummary("c-agent-dm", {
          type: "direct",
          participants: [
            makeMember("alice", "Alice", false),
            makeMember("bot", "Assistant", true),
          ],
          participantCount: 2,
          lastActivityAt: "2026-10-02T12:00:00.000Z",
        }),
        makeSummary("c-agent-group", {
          type: "group",
          metadata: { name: "Ops Room" },
          participants: [
            makeMember("alice", "Alice", false),
            makeMember("bot", "Assistant", true),
            makeMember("bob", "Bob", false),
          ],
          participantCount: 3,
          lastActivityAt: "2026-10-02T11:00:00.000Z",
        }),
        makeSummary("c-agent-truncated-group", {
          type: "group",
          metadata: { name: "Large Team" },
          participants: [
            makeMember("alice", "Alice", false),
            makeMember("bot", "Assistant", true),
          ],
          participantCount: 4,
          lastActivityAt: "2026-10-02T10:00:00.000Z",
        }),
      ],
      nextCursor: null,
    });

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    const dmRow = await screen.findByTestId("channel-list-item-c-agent-dm");
    const groupRow = screen.getByTestId("channel-list-item-c-agent-group");
    const truncatedGroupRow = screen.getByTestId(
      "channel-list-item-c-agent-truncated-group",
    );

    expect(within(dmRow).getByTestId("avatar").getAttribute("data-agent")).toBe(
      "true",
    );
    expect(
      within(groupRow).getByTestId("avatar").getAttribute("data-agent"),
    ).toBeNull();
    expect(
      within(truncatedGroupRow)
        .getByTestId("avatar")
        .getAttribute("data-agent"),
    ).toBeNull();
  });
});

describe("useTotalUnreadCount", () => {
  it("loads aggregate unread counts and updates on live message and read events", async () => {
    const client = new FakeChatClient("alice");
    let current: UnreadSummary = {
      unreadChannels: 2,
      unreadMessages: 5,
      capped: false,
    };
    client.answerUnreadSummary = async () => current;

    let latest!: ReturnType<typeof useTotalUnreadCount>;
    function Probe() {
      latest = useTotalUnreadCount({ refreshDebounceMs: 0 });
      return (
        <div data-testid="summary">
          {`${latest.unreadChannels}:${latest.unreadMessages}:${latest.capped}`}
        </div>
      );
    }

    const { unmount } = render(
      <KithwireChatProvider client={client} userId="alice">
        <Probe />
      </KithwireChatProvider>,
    );

    await waitFor(() => expect(latest.loading).toBe(false));
    expect(screen.getByTestId("summary").textContent).toBe("2:5:false");

    // Incoming message from bob triggers refresh
    current = { unreadChannels: 3, unreadMessages: 99, capped: true };
    await act(async () => {
      client.emit(
        "message",
        makeMessage(42, {
          channelId: "c-9",
          senderId: "bob",
          content: "Hey",
        }),
      );
      await flush();
    });
    expect(screen.getByTestId("summary").textContent).toBe("3:99:true");

    // Read update for alice triggers refresh
    current = { unreadChannels: 0, unreadMessages: 0, capped: false };
    await act(async () => {
      client.emit("read", "c-9", "alice", 42);
      await flush();
    });
    expect(screen.getByTestId("summary").textContent).toBe("0:0:false");

    // Manual refresh works after error
    client.answerUnreadSummary = async () => {
      throw new Error("boom");
    };
    await act(async () => {
      await latest.refresh();
    });
    expect(latest.error?.message).toBe("boom");

    unmount();
    expect(client.subscribers("message")).toBe(0);
    expect(client.subscribers("read")).toBe(0);
  });
});

describe("identity switch and cleanup", () => {
  it("never flashes previous user channels or unread counts when userId changes, and cleans up subscriptions", async () => {
    const client = new FakeChatClient("alice");
    const bobPage = deferred<ChannelListPage>();
    const bobUnread = deferred<UnreadSummary>();
    let forBob = false;
    client.answerListChannels = () =>
      forBob
        ? bobPage.promise
        : Promise.resolve({
            channels: [
              makeSummary("alice-only", {
                metadata: { name: "Alice Secret" },
                unreadCount: 4,
              }),
            ],
            nextCursor: null,
          });
    client.answerUnreadSummary = () =>
      forBob
        ? bobUnread.promise
        : Promise.resolve({
            unreadChannels: 1,
            unreadMessages: 4,
            capped: false,
          });

    const seenByUser: Array<{
      user: string;
      channelIds: string[];
      unread: number;
    }> = [];
    function Probe({ user }: { user: string }) {
      const list = useChannels({ refreshDebounceMs: 0 });
      const total = useTotalUnreadCount({ refreshDebounceMs: 0 });
      seenByUser.push({
        user,
        channelIds: list.channels.map((c) => c.id),
        unread: total.unreadMessages,
      });
      return null;
    }

    const { rerender, unmount } = render(
      <KithwireChatProvider client={client} userId="alice">
        <Probe user="alice" />
      </KithwireChatProvider>,
    );

    await waitFor(() => {
      expect(seenByUser.at(-1)).toEqual({
        user: "alice",
        channelIds: ["alice-only"],
        unread: 4,
      });
    });

    // Switch identity to Bob while Bob's fetches are still pending
    seenByUser.length = 0;
    forBob = true;
    client.userId = "bob";
    rerender(
      <KithwireChatProvider client={client} userId="bob">
        <Probe user="bob" />
      </KithwireChatProvider>,
    );

    // Every single render for Bob must start clean (never Alice's channels/unread)
    expect(seenByUser.length).toBeGreaterThan(0);
    for (const renderEntry of seenByUser) {
      expect(renderEntry).toEqual({
        user: "bob",
        channelIds: [],
        unread: 0,
      });
    }

    // Resolve Bob's data
    await act(async () => {
      bobPage.resolve({
        channels: [
          makeSummary("bob-room", {
            metadata: { name: "Bob Room" },
            unreadCount: 2,
          }),
        ],
        nextCursor: null,
      });
      bobUnread.resolve({
        unreadChannels: 1,
        unreadMessages: 2,
        capped: false,
      });
      await flush();
    });

    expect(seenByUser.at(-1)).toEqual({
      user: "bob",
      channelIds: ["bob-room"],
      unread: 2,
    });

    // Unauthorized identity reset clears channels and exposes AuthError without refetching
    const listCallsBefore = client.sent.filter(
      (s) => s.type === "list.channels",
    ).length;
    await act(async () => {
      client.emit("identityReset", "unauthorized");
      await flush();
    });
    expect(seenByUser.at(-1)).toEqual({
      user: "bob",
      channelIds: [],
      unread: 0,
    });
    expect(client.sent.filter((s) => s.type === "list.channels").length).toBe(
      listCallsBefore,
    );

    unmount();
    expect(client.subscribers("message")).toBe(0);
    expect(client.subscribers("read")).toBe(0);
    expect(client.subscribers("identityReset")).toBe(0);
  });

  it("reports AuthError on unauthorized identityReset in useChannels", async () => {
    const client = new FakeChatClient("alice");
    client.answerListChannels = async () => ({
      channels: [makeSummary("c-1", { metadata: { name: "General" } })],
      nextCursor: null,
    });

    let latest!: ReturnType<typeof useChannels>;
    function Probe() {
      latest = useChannels();
      return null;
    }

    render(
      <KithwireChatProvider client={client} userId="alice">
        <Probe />
      </KithwireChatProvider>,
    );

    await waitFor(() => expect(latest.channels).toHaveLength(1));

    await act(async () => {
      client.emit("identityReset", "unauthorized");
      await flush();
    });

    expect(latest.channels).toEqual([]);
    expect(latest.error).toBeInstanceOf(AuthError);
  });

  it("retries the failed background refresh rather than loadMore when Retry is clicked", async () => {
    const user = userEvent.setup();
    const client = new FakeChatClient("alice");
    const calls: Array<string | undefined> = [];
    let rootCount = 0;

    client.answerListChannels = async (params) => {
      calls.push(params?.cursor);
      if (params?.cursor === "p2") {
        return {
          channels: [makeSummary("c-2", { metadata: { name: "Beta" } })],
          nextCursor: "p3",
        };
      }
      rootCount += 1;
      if (rootCount === 2) {
        throw new Error("background refresh failed");
      }
      return {
        channels: [makeSummary("c-1", { metadata: { name: "Alpha" } })],
        nextCursor: "p2",
      };
    };

    render(
      <KithwireChatProvider client={client} userId="alice">
        <KithwireChannelList />
      </KithwireChatProvider>,
    );

    await screen.findByText("Alpha");
    // Load page 2 (retaining cursor "p3").
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Beta");

    // Trigger capability-driven background refresh which fails.
    await act(async () => {
      client.emit("capabilities", "c-1", ["channel.read", "message.send"]);
      await new Promise((r) => setTimeout(r, 200));
    });

    const retryBtn = await screen.findByRole("button", { name: "Retry" });
    await user.click(retryBtn);
    await waitFor(() => expect(calls).toHaveLength(4));

    // Expected: root -> p2 -> root (failed) -> root (retried), NEVER p3!
    expect(calls).toEqual([undefined, "p2", undefined, undefined]);
  });
});
