import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Channel, Message, Participant } from "@kithwire/chat-core";
import { ChatUI } from "../components/ChatUI/index";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { renderedText } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.restoreAllMocks();
});

const participant = (userId: string, isAgent: boolean): Participant => ({
  userId,
  role: "member",
  metadata: isAgent ? { agent: true } : {},
  joinedAt: "2026-01-01T00:00:00Z",
  isOnline: true,
  isAgent,
});

const channel: Channel = {
  id: "ch1",
  type: "support",
  status: "active",
  participants: [participant("u1", false), participant("agent-eve", true)],
  metadata: {},
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  unreadCount: 0,
};

function message(overrides: Partial<Message>): Message {
  return {
    id: 1,
    channelId: "ch1",
    senderId: "u2",
    type: "text",
    content: "hello",
    metadata: {},
    clientMsgId: "c1",
    isDeleted: false,
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

function mount(
  messages: Message[],
  cardRenderers: Record<string, () => never> = {},
) {
  act(() => {
    renderer = create(
      <KithwireChatProvider
        client={new FakeChatClient()}
        userId="u1"
        cardRenderers={cardRenderers}
      >
        <ChatUI
          channel={channel}
          messages={messages}
          loading={false}
          currentUserId="u1"
          connectionState="connected"
          onSend={() => {}}
          onLoadMore={() => {}}
          enableTypingIndicator={false}
        />
      </KithwireChatProvider>,
    );
  });
  return renderer as ReactTestRenderer;
}

describe("ChatUI", () => {
  it("shows reasoning only for senders that are Agent participants", () => {
    const tree = mount([
      message({
        clientMsgId: "a",
        senderId: "agent-eve",
        content: "From the agent",
        metadata: { agent: true, reasoning: "real reasoning" },
      }),
      message({
        clientMsgId: "b",
        senderId: "u2",
        content: "From a person",
        metadata: { agent: true, reasoning: "spoofed reasoning" },
      }),
    ]);
    const text = renderedText(tree.root);
    expect(text).toContain("real reasoning");
    expect(text).not.toContain("spoofed reasoning");
  });

  it("renders the rest of the conversation when one card renderer throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const tree = mount(
      [
        message({
          clientMsgId: "card",
          type: "custom",
          customType: "broken",
          content: "Card fallback text",
        }),
        message({ clientMsgId: "after", content: "Still here" }),
      ],
      {
        broken: () => {
          throw new Error("unexpected metadata");
        },
      },
    );
    const text = renderedText(tree.root);
    expect(text).toContain("Card fallback text");
    expect(text).toContain("Still here");
  });

  it("keys each day separator uniquely when days repeat out of order", () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    const tree = mount([
      message({ clientMsgId: "a", createdAt: "2026-01-01T10:00:00Z" }),
      message({ clientMsgId: "b", createdAt: "2026-01-03T10:00:00Z" }),
      message({ clientMsgId: "c", createdAt: "2026-01-01T11:00:00Z" }),
    ]);
    expect(
      tree.root.findAllByProps({ "data-testid": "date-separator" }),
    ).toHaveLength(3);
    expect(errors.filter((error) => error.includes("same key"))).toEqual([]);
  });
});
