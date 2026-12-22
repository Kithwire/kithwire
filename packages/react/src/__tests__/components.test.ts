import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import { ConnectionStatus } from "../components/ConnectionStatus/index";
import { TypingIndicatorBubble } from "../components/TypingIndicatorBubble";
import { ScrollToBottomButton } from "../components/ScrollToBottomButton";
import { MemoryCacheAdapter } from "../cache/LocalStorageCacheAdapter";
import { CardRegistry } from "../components/cards/CardRegistry";
import {
  AGENT_ACTIVITY_KEY,
  AGENT_REASONING_KEY,
  buildAgentRenderProps,
  getAgentExtras,
  resolveAgentRenderer,
} from "../components/cards/agent-renderers";
import { ReasoningPanel } from "../components/MessageContent/ReasoningPanel";
import { ActivityList } from "../components/MessageContent/ActivityList";
import { Avatar } from "../components/Avatar";
import { ChatHeader } from "../components/ChatHeader/index";
import { UserNamesContext } from "../providers/user-names";
import type { Channel, Message, Participant } from "@kithwire/chat-core";

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(element);

describe("ConnectionStatus", () => {
  it("renders nothing when connected", () => {
    expect(html(createElement(ConnectionStatus, { state: "connected" }))).toBe(
      "",
    );
  });

  it.each([
    ["disconnected", "Disconnected"],
    ["reconnecting", "Reconnecting…"],
  ] as const)("announces %s", (state, text) => {
    const status = html(createElement(ConnectionStatus, { state }));
    expect(status).toContain('role="status"');
    expect(status).toContain(text);
  });
});

describe("TypingIndicatorBubble", () => {
  it("renders nothing when nobody types", () => {
    expect(html(createElement(TypingIndicatorBubble, { userIds: [] }))).toBe(
      "",
    );
  });

  it("counts a typist it has no name for, without showing the id", () => {
    const shown = html(
      createElement(TypingIndicatorBubble, { userIds: ["user1"] }),
    );
    expect(shown).toContain("Someone is typing…");
    expect(shown).not.toContain("user1");
  });

  it("names the typists it has names for", () => {
    const named = (userIds: string[]) =>
      html(
        createElement(
          UserNamesContext.Provider,
          {
            value: (id: string) =>
              ({ u2: "Bob", u3: "Carol" })[id] as string | undefined,
          },
          createElement(TypingIndicatorBubble, { userIds }),
        ),
      );
    expect(named(["u2"])).toContain("Bob is typing…");
    expect(named(["u2", "u3"])).toContain("Bob and Carol are typing…");
    expect(named(["u2", "u9"])).toContain("2 people are typing…");
    expect(named(["u2", "u3", "u4"])).toContain("3 people are typing…");
  });
});

describe("ScrollToBottomButton", () => {
  it("renders nothing when not visible", () => {
    expect(
      html(
        createElement(ScrollToBottomButton, {
          visible: false,
          onClick: () => {},
        }),
      ),
    ).toBe("");
  });

  it("renders a labelled button when visible", () => {
    expect(
      html(
        createElement(ScrollToBottomButton, {
          visible: true,
          onClick: () => {},
        }),
      ),
    ).toContain('aria-label="Scroll to latest message"');
  });
});

describe("CardRegistry", () => {
  it("registers and retrieves card renderers", () => {
    const registry = new CardRegistry();
    const renderer = () => null;
    registry.register("link_preview", renderer);

    expect(registry.has("link_preview")).toBe(true);
    expect(registry.get("link_preview")).toBe(renderer);
  });

  it("returns undefined for unregistered types", () => {
    const registry = new CardRegistry();
    expect(registry.has("unknown")).toBe(false);
    expect(registry.get("unknown")).toBeUndefined();
  });

  it("creates from object via fromMap", () => {
    const registry = CardRegistry.fromMap({
      link_preview: () => null,
      action_card: () => null,
    });
    expect(registry.has("link_preview")).toBe(true);
    expect(registry.has("action_card")).toBe(true);
    expect(registry.has("other")).toBe(false);
  });
});

describe("MemoryCacheAdapter", () => {
  it("stores and retrieves values", () => {
    const cache = new MemoryCacheAdapter();
    cache.setItem("key", "value");
    expect(cache.getItem("key")).toBe("value");
  });

  it("returns null for missing keys", () => {
    const cache = new MemoryCacheAdapter();
    expect(cache.getItem("missing")).toBeNull();
  });

  it("removes items", () => {
    const cache = new MemoryCacheAdapter();
    cache.setItem("key", "value");
    cache.removeItem("key");
    expect(cache.getItem("key")).toBeNull();
  });

  it("getAllKeys returns all keys", () => {
    const cache = new MemoryCacheAdapter();
    cache.setItem("a", "1");
    cache.setItem("b", "2");
    expect(cache.getAllKeys()).toEqual(["a", "b"]);
  });
});

function makeAgentMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 0,
    channelId: "ch1",
    senderId: "agent-1",
    type: "text",
    content: "Hel",
    metadata: {
      agent: true,
      stream: {
        text: "Hel",
        reasoning: "thinking",
        activity: [{ id: "a", label: "Searching", status: "running" }],
      },
    },
    clientMsgId: "stream-1",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "pending",
    ...overrides,
  };
}

describe("agent renderers", () => {
  it("falls back to the default renderers when nothing is registered", () => {
    expect(
      resolveAgentRenderer(null, AGENT_REASONING_KEY, ReasoningPanel),
    ).toBe(ReasoningPanel);
    expect(
      resolveAgentRenderer(
        new CardRegistry(),
        AGENT_ACTIVITY_KEY,
        ActivityList,
      ),
    ).toBe(ActivityList);
  });

  it("registry entries under agent.reasoning / agent.activity override the defaults", () => {
    const reasoning = () => null;
    const activity = () => null;
    const registry = CardRegistry.fromMap({
      [AGENT_REASONING_KEY]: reasoning,
      [AGENT_ACTIVITY_KEY]: activity,
    });
    expect(
      resolveAgentRenderer(registry, AGENT_REASONING_KEY, ReasoningPanel),
    ).toBe(reasoning);
    expect(
      resolveAgentRenderer(registry, AGENT_ACTIVITY_KEY, ActivityList),
    ).toBe(activity);
    // Registering one key leaves the other on its default.
    const partial = CardRegistry.fromMap({ [AGENT_REASONING_KEY]: reasoning });
    expect(
      resolveAgentRenderer(partial, AGENT_ACTIVITY_KEY, ActivityList),
    ).toBe(ActivityList);
  });

  it("reads live extras from metadata.stream on a placeholder", () => {
    expect(getAgentExtras(makeAgentMsg(), true)).toEqual({
      reasoning: "thinking",
      activity: [{ id: "a", label: "Searching", status: "running" }],
      streaming: true,
    });
  });

  it("reads final extras from metadata.reasoning / metadata.activity", () => {
    const final = makeAgentMsg({
      id: 7,
      sendingStatus: "sent",
      metadata: {
        agent: true,
        activity: [{ id: "a", label: "Searching", status: "done" }],
      },
    });
    expect(getAgentExtras(final, true)).toEqual({
      activity: [{ id: "a", label: "Searching", status: "done" }],
      streaming: false,
    });
  });

  it("returns null for non-agent messages and agents without extras", () => {
    expect(getAgentExtras(makeAgentMsg({ metadata: {} }), true)).toBeNull();
    expect(
      getAgentExtras(makeAgentMsg({ id: 7, metadata: { agent: true } }), true),
    ).toBeNull();
  });

  it("builds CardRenderProps-compatible props with the key as customType", () => {
    const msg = makeAgentMsg();
    const props = buildAgentRenderProps(
      msg,
      AGENT_REASONING_KEY,
      getAgentExtras(msg, true)!,
    );
    expect(props.message).toBe(msg);
    expect(props.customType).toBe("agent.reasoning");
    expect(props.content).toBe("Hel");
    expect(props.streaming).toBe(true);
    expect(props.metadata.reasoning).toBe("thinking");
  });

  it("default renderers return null without their data", () => {
    const msg = makeAgentMsg();
    const base = {
      message: msg,
      messageId: 0,
      customType: "",
      content: "",
      actions: [],
      senderIsAgent: true,
      onAction: () => Promise.reject(new Error("Card not yet sent")),
      streaming: false,
    };
    expect(
      renderToStaticMarkup(
        createElement(ReasoningPanel, {
          ...base,
          metadata: { streaming: false },
        }),
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        createElement(ActivityList, {
          ...base,
          metadata: { streaming: false },
        }),
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        createElement(ReasoningPanel, {
          ...base,
          metadata: { streaming: true, reasoning: "x" },
        }),
      ),
    ).not.toBe("");
    expect(
      renderToStaticMarkup(
        createElement(ActivityList, {
          ...base,
          metadata: {
            streaming: true,
            activity: [{ id: "a", label: "Go", status: "pending" }],
          },
        }),
      ),
    ).not.toBe("");
  });
});

describe("agent badge", () => {
  const participant = (isAgent: boolean): Participant => ({
    userId: isAgent ? "agent-1" : "u1",
    role: "member",
    metadata: isAgent ? { agent: true } : {},
    joinedAt: "2026-01-01T00:00:00Z",
    isOnline: true,
    isAgent,
  });
  const channel = (participants: Participant[]): Channel => ({
    unreadCount: 0,
    id: "ch1",
    type: "support",
    status: "active",
    metadata: {},
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    participants,
  });
  it("Avatar renders unchanged without isAgent and adds a badge when set", () => {
    const plain = renderToStaticMarkup(createElement(Avatar, { name: "Eve" }));
    expect(plain).toContain('data-testid="avatar"');
    expect(plain).not.toContain('data-testid="agent-badge"');
    expect(
      renderToStaticMarkup(
        createElement(Avatar, { name: "Eve", isAgent: true }),
      ),
    ).toContain('data-testid="agent-badge"');
  });

  it("ChatHeader shows the badge only when a participant is an agent", () => {
    const badge = 'data-testid="agent-badge"';
    expect(
      html(
        createElement(ChatHeader, { channel: channel([participant(false)]) }),
      ),
    ).not.toContain(badge);
    expect(
      html(
        createElement(ChatHeader, {
          channel: channel([participant(false), participant(true)]),
        }),
      ),
    ).toContain(badge);
  });
});
