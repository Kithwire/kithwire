import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Channel, Message } from "@kithwire/chat-core";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { AgentBadge } from "../components/AgentBadge";
import { ChatUI } from "../components/ChatUI";
import { ChatHeader } from "../components/ChatHeader";
import { MessageContent } from "../components/MessageContent";
import { TextMessage } from "../components/MessageContent/TextMessage";
import { MessageInput } from "../components/MessageInput";
import { Modal } from "../components/Modal";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "c",
    senderId: "alice",
    type: "text",
    content: "Hello",
    metadata: {},
    clientMsgId: "m1",
    isDeleted: false,
    createdAt: "2026-09-19T10:00:00.000Z",
    updatedAt: "2026-09-19T10:00:00.000Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

const channel: Channel = {
  id: "c",
  type: "support",
  status: "active",
  participants: [
    {
      userId: "agent-1",
      role: "member",
      metadata: { agent: true },
      joinedAt: "2026-09-19T00:00:00Z",
      isOnline: true,
      isAgent: true,
    },
  ],
  metadata: {},
  createdAt: "2026-09-19T00:00:00.000Z",
  updatedAt: "2026-09-19T00:00:00.000Z",
  unreadCount: 0,
};

describe("React Web SDK polish and fixes", () => {
  it("removes Tailwind utility classes from AgentBadge", () => {
    const html = renderToStaticMarkup(<AgentBadge />);
    expect(html).toContain('class="kithwire-agent-badge-1"');
    expect(html).not.toContain("border-kithwire-border");
    expect(html).not.toContain("text-[10px]");
  });

  it("centers system and deleted rows without avatar, sender name, or timestamp", () => {
    const html = renderToStaticMarkup(
      <ChatUI
        channel={channel}
        messages={[
          makeMsg({
            id: 1,
            clientMsgId: "sys1",
            type: "system",
            content: "Alice joined",
          }),
          makeMsg({
            id: 2,
            clientMsgId: "del1",
            isDeleted: true,
            content: "",
          }),
        ]}
        loading={false}
        currentUserId="bob"
        connectionState="connected"
        onSend={() => {}}
        onLoadMore={() => {}}
      />,
    );
    expect(html).toContain('data-system="true"');
    const rows = html.split('data-testid="message-row"').slice(1);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).not.toContain('data-testid="avatar"');
      expect(row).not.toContain('data-testid="message-status"');
    }
    expect(html).toContain("Alice joined");
    expect(html).toContain("Message deleted");
  });

  it("places AgentBadge inline next to sender name instead of inside the group avatar", () => {
    const html = renderToStaticMarkup(
      <ChatUI
        channel={channel}
        messages={[
          makeMsg({
            id: 1,
            clientMsgId: "a1",
            senderId: "agent-1",
            sender: { userId: "agent-1", nickname: "Helper" },
            content: "How can I help?",
          }),
        ]}
        loading={false}
        currentUserId="bob"
        connectionState="connected"
        onSend={() => {}}
        onLoadMore={() => {}}
      />,
    );
    expect(html).toMatch(
      /<span class="kithwire-chat-ui-2">Helper<span data-testid="agent-badge"/,
    );
    // The header identifies the agent separately from the message.
    const row = html.split('data-testid="message-row"')[1] ?? "";
    expect(row).toContain('data-agent="true"');
    expect(row.match(/data-testid="agent-badge"/g)).toHaveLength(1);
    expect(row).not.toContain("kithwire-avatar-group");
  });

  it("resolves reply parent sender name and snippet without raw #id", () => {
    const html = renderToStaticMarkup(
      <ChatUI
        channel={channel}
        messages={[
          makeMsg({
            id: 10,
            clientMsgId: "m10",
            senderId: "alice",
            sender: { userId: "alice", nickname: "Alice" },
            content: "Original question",
          }),
          makeMsg({
            id: 11,
            clientMsgId: "m11",
            senderId: "bob",
            parentId: 10,
            content: "Direct answer",
          }),
        ]}
        loading={false}
        currentUserId="bob"
        connectionState="connected"
        onSend={() => {}}
        onLoadMore={() => {}}
      />,
    );
    expect(html).toContain('data-testid="reply-quote"');
    expect(html).toContain("Reply to: Alice");
    expect(html).toContain("Original question");
    expect(html).not.toContain("#10");
  });

  it("hides empty streaming text bubble when reasoning or activity is present", () => {
    const html = renderToStaticMarkup(
      <MessageContent
        isOwn={false}
        senderIsAgent
        message={makeMsg({
          id: 0,
          sendingStatus: "pending",
          content: "",
          metadata: {
            agent: true,
            stream: {
              text: "",
              reasoning: "Checking records…",
              activity: [],
            },
          },
        })}
      />,
    );
    expect(html).toContain("Checking records…");
    expect(html).not.toContain('data-testid="text-message"');
  });

  it("linkifies safe HTTP(S) URLs and leaves unsafe schemes as plain text", () => {
    const html = renderToStaticMarkup(
      <TextMessage
        isOwn={false}
        message={makeMsg({
          content:
            "Visit https://kithwire.example.com/docs. Ignore javascript:alert(1)",
        })}
      />,
    );
    expect(html).toContain(
      '<a href="https://kithwire.example.com/docs" target="_blank" rel="noopener noreferrer">https://kithwire.example.com/docs</a>.',
    );
    expect(html).not.toContain('href="javascript:');
  });

  it("uses KithwireIcon in ChatHeader action button and role=log on InfiniteList", () => {
    const headerHtml = renderToStaticMarkup(
      <ChatHeader channel={channel} onHeaderActionClick={() => {}} />,
    );
    expect(headerHtml).toContain("<svg");
    expect(headerHtml).not.toContain("⋮");

    const chatHtml = renderToStaticMarkup(
      <ChatUI
        channel={channel}
        messages={[makeMsg()]}
        loading={false}
        currentUserId="bob"
        connectionState="connected"
        onSend={() => {}}
        onLoadMore={() => {}}
      />,
    );
    expect(chatHtml).toContain('role="log"');
    expect(chatHtml).toContain('aria-label="Messages"');
  });

  it("renders replyTo and editing banners in MessageInput", () => {
    const replyHtml = renderToStaticMarkup(
      <MessageInput
        onSend={() => {}}
        replyTo={{ content: "Hello there", senderName: "Alice", messageId: 1 }}
        onCancelReply={() => {}}
      />,
    );
    expect(replyHtml).toContain('data-testid="composer-banner"');
    expect(replyHtml).toContain("Replying to: Alice: Hello there");

    const editHtml = renderToStaticMarkup(
      <MessageInput
        onSend={() => {}}
        editing={{ content: "Old draft", messageId: 2 }}
        onCancelEdit={() => {}}
      />,
    );
    expect(editHtml).toContain("Editing: Old draft");
    expect(editHtml).toContain("Old draft");
  });

  it("does not leak hidden visible_to parent messages in reply quotes (P0)", () => {
    const html = renderToStaticMarkup(
      <ChatUI
        channel={channel}
        messages={[
          makeMsg({
            id: 10,
            clientMsgId: "secret-parent",
            senderId: "secret-user",
            sender: { userId: "secret-user", nickname: "SecretSender" },
            content: "Top secret alice-only note",
            metadata: { visible_to: ["alice"] },
          }),
          makeMsg({
            id: 11,
            clientMsgId: "public-reply",
            senderId: "alice",
            sender: { userId: "alice", nickname: "Alice" },
            parentId: 10,
            content: "Public reply",
          }),
        ]}
        loading={false}
        currentUserId="bob"
        connectionState="connected"
        onSend={() => {}}
        onLoadMore={() => {}}
      />,
    );
    expect(html).toContain("Public reply");
    expect(html).not.toContain("Top secret alice-only note");
    expect(html).not.toContain("SecretSender");
  });

  it("keeps pinned readers scrolled to bottom on ResizeObserver growth and distinguishes prepend from append", () => {
    let resizeCallback: (() => void) | undefined;
    const observe = vi.fn();
    const disconnect = vi.fn();
    class MockResizeObserver {
      constructor(cb: () => void) {
        resizeCallback = cb;
      }
      observe = observe;
      disconnect = disconnect;
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    let offset = 300;
    const scrollEl = {
      scrollHeight: 600,
      clientHeight: 300,
      get scrollTop() {
        return offset;
      },
      set scrollTop(next: number) {
        offset = Math.min(next, this.scrollHeight - this.clientHeight);
      },
    };
    const contentEl = { firstElementChild: null as unknown };

    const makeChat = (messages: Message[]) => (
      <ChatUI
        channel={channel}
        messages={messages}
        loading={false}
        currentUserId="bob"
        connectionState="connected"
        onSend={() => {}}
        onLoadMore={() => {}}
      />
    );

    const m1 = makeMsg({ id: 1, clientMsgId: "m1", content: "First" });
    const m2 = makeMsg({ id: 2, clientMsgId: "m2", content: "Streaming..." });

    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(makeChat([m1, m2]), {
        createNodeMock: (el) => {
          const props = el.props as Record<string, unknown>;
          if (props["data-testid"] === "infinite-list") return scrollEl;
          if (props["data-testid"] === "infinite-list-content")
            return contentEl;
          return null;
        },
      });
    });

    expect(observe).toHaveBeenCalledWith(contentEl);
    expect(observe).toHaveBeenCalledWith(scrollEl);
    expect(scrollEl.scrollTop).toBe(300);
    scrollEl.clientHeight = 200;
    act(() => resizeCallback?.());
    expect(scrollEl.scrollTop).toBe(400);

    // Streaming grows content height in place without changing messageCount or keys.
    scrollEl.scrollHeight = 820;
    act(() => {
      resizeCallback?.();
    });
    expect(scrollEl.scrollTop).toBe(620);

    // The queued scroll from pinning can arrive after a failed image adds its
    // retry button, but before ResizeObserver has processed the extra height.
    const listNode = tree.root.findByProps({ "data-testid": "infinite-list" });
    scrollEl.scrollHeight = 872;
    act(() => listNode.props["onScroll"]());
    act(() => resizeCallback?.());
    expect(scrollEl.scrollTop).toBe(672);

    // User scrolls near the top (not at bottom).
    scrollEl.scrollTop = 20;
    act(() => {
      listNode.props["onScroll"]();
    });

    scrollEl.clientHeight = 300;
    act(() => resizeCallback?.());
    expect(scrollEl.scrollTop).toBe(20);

    // Appending a new message at the bottom must NOT shift scrollTop as if prepended.
    scrollEl.scrollHeight = 972;
    const m3 = makeMsg({ id: 3, clientMsgId: "m3", content: "Appended" });
    act(() => {
      tree.update(makeChat([m1, m2, m3]));
    });
    expect(scrollEl.scrollTop).toBe(20);

    // Prepending older history changes firstKey and MUST shift scrollTop by the height delta.
    scrollEl.scrollHeight = 1172;
    const m0 = makeMsg({
      id: 0,
      clientMsgId: "m0",
      createdAt: "2026-09-18T10:00:00.000Z",
      content: "Older",
    });
    act(() => {
      tree.update(makeChat([m0, m1, m2, m3]));
    });
    expect(scrollEl.scrollTop).toBe(220);

    act(() => {
      tree.unmount();
    });
    expect(disconnect).toHaveBeenCalled();
  });

  it("counts only unseen appended visible messages (ignoring separators, hidden messages, prepends, and pending confirmation)", () => {
    const scrollEl = {
      scrollHeight: 1000,
      clientHeight: 300,
      scrollTop: 700,
    };
    const makeChat = (messages: Message[]) => (
      <ChatUI
        channel={channel}
        messages={messages}
        loading={false}
        currentUserId="bob"
        connectionState="connected"
        onSend={() => {}}
        onLoadMore={() => {}}
      />
    );

    const m1 = makeMsg({
      id: 1,
      clientMsgId: "m1",
      createdAt: "2026-09-19T10:00:00.000Z",
    });
    const pending = makeMsg({
      id: 0,
      clientMsgId: "pending-1",
      senderId: "bob",
      sendingStatus: "pending",
      createdAt: "2026-09-19T10:01:00.000Z",
    });

    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(makeChat([m1, pending]), {
        createNodeMock: (el) =>
          (el.props as Record<string, unknown>)["data-testid"] ===
          "infinite-list"
            ? scrollEl
            : null,
      });
    });

    // Scroll away from bottom.
    scrollEl.scrollTop = 100;
    act(() => {
      tree.root
        .findByProps({ "data-testid": "infinite-list" })
        .props["onScroll"]();
    });

    // 1. Confirming a pending message must NOT increment unread count.
    const confirmed = { ...pending, id: 2, sendingStatus: "sent" as const };
    act(() => {
      tree.update(makeChat([m1, confirmed]));
    });
    expect(
      tree.root.findAllByProps({ "data-testid": "unread-count" }),
    ).toHaveLength(0);

    // 2. Arriving hidden message must NOT increment unread count.
    const hidden = makeMsg({
      id: 3,
      clientMsgId: "hidden-1",
      metadata: { visible_to: ["alice"] },
      createdAt: "2026-09-19T10:02:00.000Z",
    });
    act(() => {
      tree.update(makeChat([m1, confirmed, hidden]));
    });
    expect(
      tree.root.findAllByProps({ "data-testid": "unread-count" }),
    ).toHaveLength(0);

    // 3. Prepending older history must NOT increment unread count.
    const older = makeMsg({
      id: 99,
      clientMsgId: "older-0",
      createdAt: "2026-09-18T10:00:00.000Z",
    });
    act(() => {
      tree.update(makeChat([older, m1, confirmed, hidden]));
    });
    expect(
      tree.root.findAllByProps({ "data-testid": "unread-count" }),
    ).toHaveLength(0);

    // 4. Appending 1 message on a new day (which also adds a day separator) counts as 1, not 2.
    const nextDay = makeMsg({
      id: 4,
      clientMsgId: "next-day",
      createdAt: "2026-09-20T10:00:00.000Z",
    });
    act(() => {
      tree.update(makeChat([older, m1, confirmed, hidden, nextDay]));
    });
    const badge = tree.root.findByProps({ "data-testid": "unread-count" });
    expect(JSON.stringify(badge.children)).toContain("1");
    expect(JSON.stringify(badge.children)).not.toContain("2");

    // 5. Confirmed messages arriving before a trailing pending/failed send still count as unread.
    const trailingFailed = makeMsg({
      id: 0,
      clientMsgId: "failed-tail",
      senderId: "bob",
      sendingStatus: "failed",
      createdAt: "2026-09-20T10:05:00.000Z",
    });
    act(() => {
      tree.update(
        makeChat([older, m1, confirmed, hidden, nextDay, trailingFailed]),
      );
    });
    const beforePending1 = makeMsg({
      id: 5,
      clientMsgId: "arrival-1",
      createdAt: "2026-09-20T10:01:00.000Z",
    });
    const beforePending2 = makeMsg({
      id: 6,
      clientMsgId: "arrival-2",
      createdAt: "2026-09-20T10:02:00.000Z",
    });
    const beforePending3 = makeMsg({
      id: 7,
      clientMsgId: "arrival-3",
      createdAt: "2026-09-20T10:03:00.000Z",
    });
    act(() => {
      tree.update(
        makeChat([
          older,
          m1,
          confirmed,
          hidden,
          nextDay,
          beforePending1,
          beforePending2,
          beforePending3,
          trailingFailed,
        ]),
      );
    });
    const updatedBadge = tree.root.findByProps({
      "data-testid": "unread-count",
    });
    // 1 (nextDay) + 1 (trailingFailed) + 3 (confirmed arrivals before trailing failed send) = 5.
    expect(JSON.stringify(updatedBadge.children)).toContain("5");

    act(() => {
      tree.unmount();
    });
  });

  it("preserves user edit draft across parent re-renders, awaits async onSubmit, and keeps draft on rejection", async () => {
    const onSend = vi.fn();
    let rejectFirst!: (reason?: unknown) => void;
    let resolveSecond!: () => void;
    const onSubmit = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    let tree!: ReactTestRenderer;

    act(() => {
      tree = create(
        <MessageInput
          onSend={onSend}
          editing={{ messageId: 7, content: "Original", onSubmit }}
        />,
      );
    });

    const field = () => tree.root.findByProps({ "data-testid": "input-field" });
    expect(field().props["value"]).toBe("Original");

    // User edits the draft.
    act(() => {
      field().props["onChange"]({
        target: {
          value: "Edited draft",
          style: { height: "" },
          scrollHeight: 40,
        },
      });
    });
    expect(field().props["value"]).toBe("Edited draft");

    // Parent re-renders with a new object reference for the same messageId.
    act(() => {
      tree.update(
        <MessageInput
          onSend={onSend}
          editing={{ messageId: 7, content: "Original", onSubmit }}
        />,
      );
    });
    expect(field().props["value"]).toBe("Edited draft");

    // First submit rejects: draft MUST stay intact, textarea/send lock while pending, and never produce an unhandled rejection.
    act(() => {
      tree.root.findByProps({ "data-testid": "send-btn" }).props["onClick"]();
    });
    expect(onSubmit).toHaveBeenCalledWith("Edited draft");
    expect(onSend).not.toHaveBeenCalled();
    expect(field().props["value"]).toBe("Edited draft");
    expect(field().props["disabled"]).toBe(true);
    expect(
      tree.root.findByProps({ "data-testid": "send-btn" }).props["disabled"],
    ).toBe(true);

    await act(async () => {
      rejectFirst(new Error("Network error"));
      await Promise.resolve();
    });
    expect(field().props["value"]).toBe("Edited draft");
    expect(field().props["disabled"]).toBe(false);

    // Second submit resolves: textarea locks while pending and draft clears only AFTER resolution.
    act(() => {
      tree.root.findByProps({ "data-testid": "send-btn" }).props["onClick"]();
    });
    expect(field().props["value"]).toBe("Edited draft");
    expect(field().props["disabled"]).toBe(true);
    await act(async () => {
      resolveSecond();
      await Promise.resolve();
    });
    expect(field().props["value"]).toBe("");
    expect(field().props["disabled"]).toBe(false);

    // Editing without onSubmit must never fall back to sending a duplicate message.
    act(() => {
      tree.update(
        <MessageInput
          onSend={onSend}
          editing={{ messageId: 8, content: "No handler" }}
        />,
      );
    });
    act(() => {
      tree.root.findByProps({ "data-testid": "send-btn" }).props["onClick"]();
    });
    expect(onSend).not.toHaveBeenCalled();

    act(() => {
      tree.unmount();
    });
  });

  it("propagates provider appearance/theme to an initially open server-rendered Modal", () => {
    const html = renderToStaticMarkup(
      <KithwireChatProvider
        client={new FakeChatClient()}
        userId="bob"
        appearance="dark"
        theme={{ "--color-kithwire-primary": "#ff0055" }}
      >
        <Modal open onClose={() => {}}>
          <span>Inside modal</span>
        </Modal>
      </KithwireChatProvider>,
    );
    expect(html).toContain('data-testid="modal"');
    expect(html).toContain('data-kithwire-appearance="dark"');
    expect(html).toContain("--color-kithwire-primary:#ff0055");
  });

  it("isolates synchronous throwing custom renderMessage inside MessageErrorBoundary", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <ChatUI
          channel={channel}
          messages={[
            makeMsg({ id: 1, clientMsgId: "bad", content: "Broken" }),
            makeMsg({ id: 2, clientMsgId: "good", content: "Healthy" }),
          ]}
          loading={false}
          currentUserId="bob"
          connectionState="connected"
          onSend={() => {}}
          onLoadMore={() => {}}
          renderMessage={({ message }) => {
            if (message.id === 1) throw new Error("sync boom");
            return <div data-testid="healthy-row">{message.content}</div>;
          }}
        />,
      );
    });
    expect(
      tree.root.findByProps({ "data-testid": "healthy-row" }).children,
    ).toEqual(["Healthy"]);
    expect(
      tree.root.findAllByProps({ "data-testid": "unknown-message" }),
    ).toHaveLength(1);
    spy.mockRestore();
    act(() => {
      tree.unmount();
    });
  });

  it("balances URL trailing punctuation in linear time", () => {
    const html = renderToStaticMarkup(
      <TextMessage
        isOwn={false}
        message={makeMsg({
          content: "See (https://en.wikipedia.org/wiki/Foo_(bar)).",
        })}
      />,
    );
    expect(html).toContain(
      '(<a href="https://en.wikipedia.org/wiki/Foo_(bar)" target="_blank" rel="noopener noreferrer">https://en.wikipedia.org/wiki/Foo_(bar)</a>).',
    );
  });
});
