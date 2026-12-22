import { act, type ReactElement } from "react";
import {
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
} from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Channel, Participant } from "@kithwire/chat-core";
import { FakeChatClient, makeMessage } from "@kithwire/chat-core/testing";
import {
  builtinCardRenderers,
  KithwireChatProvider,
} from "@kithwire/chat-react";

// `app/seed.ts` reads the seed `next.config.mjs` embeds at build time; the
// test supplies its own before anything imports it.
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
  useRouter: () => ({ push: () => {} }),
  usePathname: () => "/",
}));

import { ChatScreen } from "../app/(chat)/chat/[channelId]/chat-screen";
import { ConnectedScreen } from "../app/(chat)/connected/[channelId]/connected-screen";
import { seedUserName } from "../app/seed";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const member = (userId: string, isAgent = false): Participant => ({
  userId,
  role: "member",
  metadata: isAgent ? { agent: true } : {},
  joinedAt: "2026-01-01T00:00:00Z",
  isOnline: true,
  isAgent,
});

const channel: Channel = {
  id: "c1",
  type: "group",
  status: "active",
  participants: [member("alice"), member("bob"), member("agent-eve", true)],
  metadata: { name: "Demo" },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  unreadCount: 0,
};

/** Alice's client, with one stored message from Bob as REST history returns it. */
function aliceClient() {
  const client = new FakeChatClient("alice");
  client.connectionState = "connected";
  client.answerGetChannel = async () => channel;
  client.answerGetMessages = async () => ({
    messages: [
      makeMessage(7, { channelId: "c1", senderId: "bob", content: "Morning" }),
    ],
    hasMore: false,
  });
  return client;
}

async function mount(
  client: FakeChatClient,
  screen: ReactElement,
  createNodeMock?: (element: ReactElement) => unknown,
) {
  await act(async () => {
    renderer = create(
      <KithwireChatProvider
        client={client}
        userId="alice"
        cardRenderers={builtinCardRenderers}
        resolveUserName={seedUserName}
      >
        {screen}
      </KithwireChatProvider>,
      { createNodeMock },
    );
  });
  return renderer!.root;
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const labelled = (root: ReactTestInstance, label: string) =>
  root.find(
    (node) =>
      typeof node.type === "string" && node.props["aria-label"] === label,
  );

it("follows reflow and composer growth only while reading the latest message", async () => {
  let resize = () => {};
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  try {
    const list = {
      scrollHeight: 800,
      scrollTop: 400,
      clientHeight: 400,
    };
    const content = {};
    const root = await mount(
      aliceClient(),
      <ChatScreen channelId="c1" />,
      (element) => {
        const id = (element.props as Record<string, unknown>)["data-testid"];
        if (id === "infinite-list") return list;
        return id === "infinite-list-content" ? content : null;
      },
    );
    expect(observe).toHaveBeenCalledWith(list);
    expect(observe).toHaveBeenCalledWith(content);
    list.scrollHeight += 1200;
    resize();
    expect(list.scrollTop).toBe(list.scrollHeight);
    list.scrollTop = 1600;
    list.clientHeight -= 128;
    resize();
    expect(list.scrollTop).toBe(list.scrollHeight);
    list.scrollTop = 200;
    act(() => root.findByProps({ role: "log" }).props["onScroll"]());
    list.scrollHeight += 48;
    resize();
    expect(list.scrollTop).toBe(200);
    act(() => renderer?.unmount());
    renderer = undefined;
    expect(disconnect).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

const screens = [
  {
    name: "the screen composed from hooks",
    screen: <ChatScreen channelId="c1" />,
    input: "Message",
    send: "Send message",
  },
  {
    name: "the <KithwireChannel> screen",
    screen: <ConnectedScreen channelId="c1" />,
    input: "Type a message…",
    send: "Send",
  },
];

describe.each(screens)("$name", ({ screen, input, send }) => {
  it("keeps the reader anchored while loading an earlier page", async () => {
    const client = aliceClient();
    const list = { scrollTop: 0, scrollHeight: 1200, clientHeight: 480 };
    const requests: (number | undefined)[] = [];
    client.answerGetMessages = async (_id, { before }) => {
      requests.push(before);
      if (before) list.scrollHeight += 320;
      return {
        messages: [
          makeMessage(before ? 3 : 7, {
            channelId: "c1",
            senderId: "bob",
            content: before ? "Earlier reply" : "Newest reply",
          }),
        ],
        hasMore: !before,
      };
    };
    const root = await mount(client, screen, (el) =>
      (el.props as { role?: string }).role === "log" ? list : null,
    );
    const log = root.findByProps({ role: "log" });
    expect(log.props["tabIndex"]).toBe(0);
    expect(log.props["aria-live"]).toBe("polite");
    list.scrollTop = 40;
    await act(async () => log.props["onScroll"]());
    expect(requests).toEqual([undefined, 7]);
    expect(textOf(root)).toContain("Earlier reply");
    expect(list.scrollTop).toBe(360);
  });

  it("returns keyboard focus to the input when Send becomes disabled", async () => {
    const focus = vi.fn();
    const root = await mount(aliceClient(), screen, (el) =>
      el.type === "textarea" ? { focus, style: {} } : null,
    );
    await act(async () => {
      labelled(root, input).props["onChange"]({
        target: { value: "One message", style: {}, scrollHeight: 24 },
      });
    });
    focus.mockClear();
    await act(async () => labelled(root, send).props["onClick"]({ detail: 0 }));
    expect(focus).toHaveBeenCalledOnce();
    expect(labelled(root, send).props["disabled"]).toBe(true);
  });

  it("shows the history with the sample's display names, never a user id", async () => {
    const root = await mount(aliceClient(), screen);
    const shown = textOf(root);
    expect(shown).toContain("Morning");
    expect(shown).toContain("Bob");
    expect(shown).toContain("Demo");
  });

  it("sends what is written and shows it at once", async () => {
    const client = aliceClient();
    const root = await mount(client, screen);
    await act(async () => {
      labelled(root, input).props["onChange"]({
        target: { value: "Hello Bob", style: {}, scrollHeight: 24 },
      });
    });
    await act(async () => {
      labelled(root, send).props["onClick"]();
    });
    expect(
      client.sent.filter((sent) => sent.type === "message.send"),
    ).toMatchObject([{ channelId: "c1", params: { content: "Hello Bob" } }]);
    expect(textOf(root)).toContain("Hello Bob");
  });

  it("turns the /action demo command into an action card", async () => {
    const client = aliceClient();
    const root = await mount(client, screen);
    await act(async () => {
      labelled(root, input).props["onChange"]({
        target: { value: "/action", style: {}, scrollHeight: 24 },
      });
    });
    await act(async () => {
      labelled(root, send).props["onClick"]();
    });
    expect(
      client.sent.filter((sent) => sent.type === "message.send"),
    ).toMatchObject([
      { params: { type: "custom", customType: "action_card" } },
    ]);
    expect(textOf(root)).toContain("Accept");
  });

  it("names who is typing", async () => {
    const client = aliceClient();
    const root = await mount(client, screen);
    await act(async () => client.emit("typing", "c1", "bob", true));
    expect(textOf(root)).toContain("Bob is typing…");
    await act(async () => client.emit("typing", "c1", "bob", false));
    expect(textOf(root)).not.toContain("is typing");
  });

  it("marks an own message as read once Bob has read it", async () => {
    const client = aliceClient();
    client.answerGetMessages = async () => ({
      messages: [makeMessage(9, { channelId: "c1", senderId: "alice" })],
      hasMore: false,
    });
    const root = await mount(client, screen);
    expect(textOf(root).toLowerCase()).not.toContain("read");
    await act(async () => client.emit("read", "c1", "bob", 9));
    expect(textOf(root).toLowerCase()).toContain("read");
  });
});
