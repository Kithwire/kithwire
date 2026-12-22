import { act, type ReactElement } from "react";
import {
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
} from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChannelSummary } from "@kithwire/chat-core";
import { FakeChatClient, makeMessage } from "@kithwire/chat-core/testing";
import { KithwireChatProvider } from "@kithwire/chat-react";

vi.hoisted(() => {
  process.env["NEXT_PUBLIC_KITHWIRE_SEED"] = JSON.stringify({
    applicationId: "demo",
    users: [
      { id: "alice", displayName: "Alice" },
      { id: "bob", displayName: "Bob" },
    ],
    agent: { userId: "agent-eve", displayName: "Eve" },
    channels: [{ id: "c1", name: "Demo", type: "group" }],
    gatewayUrl: "http://localhost:3100",
    tokenBackendUrl: "http://localhost:3001",
  });
});

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) => (
    <a href={String(href)} {...rest}>
      {children as ReactElement}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/chat",
}));

import { seedUserName } from "../app/seed";
import { AppShell } from "../app/shell";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

function makeSummary(
  id: string,
  overrides: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    type: "group",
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
        isOnline: true,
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

async function mountShell(client: FakeChatClient) {
  await act(async () => {
    renderer = create(
      <KithwireChatProvider
        client={client}
        userId="alice"
        resolveUserName={seedUserName}
      >
        <AppShell>
          <div>Main</div>
        </AppShell>
      </KithwireChatProvider>,
    );
  });
  return renderer!.root;
}

describe("AppShell sidebar", () => {
  it("hides visible_to-excluded previews, formats multi-peer titles, and shows honest capped unread badges", async () => {
    const client = new FakeChatClient("alice");
    client.connectionState = "connected";
    client.answerUnreadSummary = async () => ({
      unreadChannels: 1,
      unreadMessages: 1,
      capped: true,
    });
    const member = (userId: string, nickname: string) => ({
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
        makeSummary("c-group", {
          participants: [
            member("alice", "Alice"),
            member("bob", "Bob"),
            member("carol", "Carol"),
            member("dave", "Dave"),
            member("erin", "Erin"),
          ],
          participantCount: 5,
          lastMessage: makeMessage(1, {
            channelId: "c-group",
            senderId: "bob",
            content: "Secret for Bob only",
            metadata: { visible_to: ["bob"] },
          }),
          unreadCount: 1,
        }),
      ],
      nextCursor: null,
    });

    const root = await mountShell(client);
    const fullText = textOf(root);
    expect(fullText).toContain("Bob, Carol, Dave +1");
    expect(fullText).not.toContain("Secret for Bob only");

    // Capped with unreadMessages === 1 must show "1+", never "99+"
    const totalBadge = root.findByProps({ "data-testid": "total-unread" });
    expect(textOf(totalBadge)).toContain("1+");
    expect(textOf(totalBadge)).not.toContain("99+");
  });

  it("omits total-unread badge when capped is true and unreadMessages is 0, and shows empty state", async () => {
    const client = new FakeChatClient("alice");
    client.connectionState = "connected";
    client.answerUnreadSummary = async () => ({
      unreadChannels: 0,
      unreadMessages: 0,
      capped: true,
    });
    client.answerListChannels = async () => ({
      channels: [],
      nextCursor: null,
    });

    const root = await mountShell(client);
    expect(root.findAllByProps({ "data-testid": "total-unread" })).toHaveLength(
      0,
    );
    expect(
      textOf(root.findByProps({ "data-testid": "sidebar-empty" })),
    ).toContain("No conversations yet");
  });

  it("shows inline error with Retry when loadMore fails with existing channels", async () => {
    const client = new FakeChatClient("alice");
    client.connectionState = "connected";
    let failSecond = true;
    client.answerListChannels = async (params) => {
      if (params?.cursor === "next-page") {
        if (failSecond) throw new Error("boom");
        return {
          channels: [makeSummary("c-2", { metadata: { name: "Page Two" } })],
          nextCursor: null,
        };
      }
      return {
        channels: [makeSummary("c-1", { metadata: { name: "Page One" } })],
        nextCursor: "next-page",
      };
    };

    const root = await mountShell(client);
    expect(textOf(root)).toContain("Page One");

    const loadMoreBtn = root.find(
      (n) => n.type === "button" && textOf(n) === "Load more",
    );
    await act(async () => {
      loadMoreBtn.props["onClick"]();
    });

    const inlineError = root.findByProps({
      "data-testid": "sidebar-inline-error",
    });
    expect(textOf(inlineError)).toContain("Channels couldn't be loaded");
    expect(textOf(root)).toContain("Page One");

    failSecond = false;
    const retryBtn = inlineError.find((n) => n.type === "button");
    await act(async () => {
      retryBtn.props["onClick"]();
    });

    expect(textOf(root)).toContain("Page Two");
    expect(
      root.findAllByProps({ "data-testid": "sidebar-inline-error" }),
    ).toHaveLength(0);
  });
});
