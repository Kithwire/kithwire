import { act, StrictMode, type ReactNode } from "react";
import {
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
} from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  Channel,
  Message,
  Participant,
  SendMessageParams,
} from "@kithwire/chat-core";
import {
  deferred,
  FakeChatClient,
  makeMessage,
} from "@kithwire/chat-core/testing";
import {
  KithwireChannel,
  type KithwireChannelComposerProps,
  type KithwireChannelProps,
} from "../components/KithwireChannel/index";
import { useUserNames } from "../hooks/useUserNames";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { byName, renderedText } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

const member = (userId: string): Participant => ({
  userId,
  role: "member",
  metadata: {},
  joinedAt: "2026-01-01T00:00:00Z",
  isOnline: true,
  isAgent: false,
});

const channelOf = (id: string): Channel => ({
  id,
  type: "group",
  status: "active",
  participants: [member("alice"), member("bob"), member("carol")],
  metadata: {},
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  unreadCount: 0,
});

function chatClient() {
  const client = new FakeChatClient("alice");
  client.connectionState = "connected";
  client.answerGetChannel = async (id) => channelOf(id);
  client.answerGetMessages = async () => ({ messages: [], hasMore: false });
  return client;
}

/** Signs `userId` in on the fake as the provider's `connect` would. */
function signIn(client: FakeChatClient, userId: string) {
  client.answerConnect = async () => {
    if (client.userId === userId) return;
    client.userId = userId;
    client.emit("identityReset", "switched");
  };
}

const sends = (client: FakeChatClient) =>
  client.sent.filter((sent) => sent.type === "message.send");
const testId = (root: ReactTestInstance, id: string) =>
  root.findAll(
    (node) => typeof node.type === "string" && node.props["data-testid"] === id,
  );

function tree(
  client: FakeChatClient,
  userId: string,
  props: KithwireChannelProps,
  extra: ReactNode = null,
) {
  return (
    <StrictMode>
      <KithwireChatProvider client={client} userId={userId}>
        <KithwireChannel {...props} />
        {extra}
      </KithwireChatProvider>
    </StrictMode>
  );
}

async function write(root: ReactTestInstance, value: string) {
  await act(async () => {
    testId(root, "input-field")[0]!.props["onChange"]({
      target: { value, style: {}, scrollHeight: 24 },
    });
  });
}

describe("KithwireChannel scope under Strict Mode", () => {
  it("drops a send whose onBeforeSendMessage answers after another user signed in", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const held = deferred<SendMessageParams>();
    const props = {
      channelId: "alice-room",
      onBeforeSendMessage: () => held.promise,
    };
    await act(async () => {
      renderer = create(tree(client, "alice", props));
    });
    const root = renderer!.root;
    await write(root, "Alice's private note");
    await act(async () => byName(root, "Send").props["onClick"]());

    signIn(client, "bob");
    await act(async () => {
      renderer!.update(
        tree(client, "bob", { ...props, channelId: "bob-room" }),
      );
    });
    await act(async () => held.resolve({ content: "Alice's private note" }));
    expect(sends(client)).toEqual([]);
  });

  it("drops a send whose onBeforeSendMessage answers after the channel changed", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const held = deferred<SendMessageParams>();
    const sent: Message[] = [];
    const props = {
      channelId: "first",
      onBeforeSendMessage: () => held.promise,
      onMessageSent: (message: Message) => sent.push(message),
    };
    await act(async () => {
      renderer = create(tree(client, "alice", props));
    });
    await write(renderer!.root, "for the first room");
    await act(async () => byName(renderer!.root, "Send").props["onClick"]());
    await act(async () => {
      renderer!.update(
        tree(client, "alice", { ...props, channelId: "second" }),
      );
    });
    await act(async () => held.resolve({ content: "for the first room" }));
    expect(sends(client)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("still sends under Strict Mode while nothing changed", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const props = {
      channelId: "room",
      onBeforeSendMessage: async (params: SendMessageParams) => params,
    };
    await act(async () => {
      renderer = create(tree(client, "alice", props));
    });
    await write(renderer!.root, "hello");
    await act(async () => byName(renderer!.root, "Send").props["onClick"]());
    expect(sends(client)).toMatchObject([
      { channelId: "room", params: { content: "hello" } },
    ]);
  });

  it("sends nothing from a custom composer's saved send after the channel changed", async () => {
    const client = chatClient();
    signIn(client, "alice");
    let firstSend: KithwireChannelComposerProps["send"] | undefined;
    const props = {
      channelId: "first",
      renderComposer: (given: KithwireChannelComposerProps) => {
        firstSend ??= given.send;
        return null;
      },
    };
    await act(async () => {
      renderer = create(tree(client, "alice", props));
    });
    await act(async () => {
      renderer!.update(
        tree(client, "alice", { ...props, channelId: "second" }),
      );
    });
    await act(async () => firstSend!({ content: "for the first room" }));
    expect(sends(client)).toEqual([]);
  });

  it("starts the next channel with an empty draft", async () => {
    const client = chatClient();
    signIn(client, "alice");
    await act(async () => {
      renderer = create(tree(client, "alice", { channelId: "first" }));
    });
    await write(renderer!.root, "half a thought");
    await act(async () => {
      renderer!.update(tree(client, "alice", { channelId: "second" }));
    });
    expect(testId(renderer!.root, "input-field")[0]!.props["value"]).toBe("");
  });

  it("never posts a file chosen in a custom composer after the channel changed", async () => {
    const client = chatClient();
    signIn(client, "alice");
    let composer: KithwireChannelComposerProps | undefined;
    const props = {
      channelId: "first",
      renderComposer: (given: KithwireChannelComposerProps) => {
        composer = given;
        return null;
      },
    };
    client.answerUploadUrl = async () => ({
      uploadUrl: "https://storage.example/put",
      storageKey: "uploads/k",
      expiresAt: "",
    });
    const put = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal("fetch", put);
    await act(async () => {
      renderer = create(tree(client, "alice", props));
    });
    const firstSendFile = composer!.sendFile!;
    await act(async () => {
      renderer!.update(
        tree(client, "alice", { ...props, channelId: "second" }),
      );
    });
    let result: Message | null | undefined;
    await act(async () => {
      result = await firstSendFile(new File(["x"], "late.pdf"));
    });
    expect(result).toBeNull();
    expect(client.sent.filter((s) => s.type === "upload.request")).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  });

  it("offers a custom composer no sendFile when attachments are off", async () => {
    const client = chatClient();
    signIn(client, "alice");
    let composer: KithwireChannelComposerProps | undefined;
    await act(async () => {
      renderer = create(
        tree(client, "alice", {
          channelId: "room",
          attachments: false,
          renderComposer: (given) => {
            composer = given;
            return null;
          },
        }),
      );
    });
    expect(composer?.sendFile).toBeUndefined();
  });

  it("reports a retry that succeeds after a failure to onMessageSent", async () => {
    const client = chatClient();
    signIn(client, "alice");
    let refuse = true;
    client.answerSend = async (local) => {
      if (refuse) throw new Error("refused");
      return { ...local, id: 31, sendingStatus: "sent" };
    };
    const outcomes: string[] = [];
    await act(async () => {
      renderer = create(
        tree(client, "alice", {
          channelId: "room",
          onMessageSent: (m) => outcomes.push(`sent ${m.id}`),
          onSendFailed: (e) => outcomes.push(`failed ${e.message}`),
        }),
      );
    });
    await write(renderer!.root, "Try me");
    await act(async () => byName(renderer!.root, "Send").props["onClick"]());
    refuse = false;
    await act(async () => byName(renderer!.root, "Retry").props["onClick"]());
    expect(outcomes).toEqual(["failed refused", "sent 31"]);
  });
});

describe("display names across a user switch", () => {
  it("shows none of the previous user's learned names on the next user's first render", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const seen: Array<string | undefined> = [];
    function Probe() {
      seen.push(useUserNames()("carol"));
      return null;
    }
    const view = (userId: string) => (
      <KithwireChatProvider client={client} userId={userId}>
        <Probe />
      </KithwireChatProvider>
    );
    await act(async () => {
      renderer = create(view("alice"));
    });
    await act(async () =>
      client.emit(
        "message",
        makeMessage(5, {
          senderId: "carol",
          sender: { userId: "carol", nickname: "Carol (Alice's contact)" },
        }),
      ),
    );
    expect(seen.at(-1)).toBe("Carol (Alice's contact)");
    const before = seen.length;
    signIn(client, "bob");
    await act(async () => {
      renderer!.update(view("bob"));
    });
    expect(seen.slice(before)).not.toContain("Carol (Alice's contact)");
  });
});

describe("read receipts from what the user can see", () => {
  /** An IntersectionObserver the test drives. */
  class Observer {
    static all: Observer[] = [];
    observed = new Set<object>();
    constructor(readonly callback: (entries: unknown[]) => void) {
      Observer.all.push(this);
    }
    observe(target: object) {
      this.observed.add(target);
    }
    unobserve(target: object) {
      this.observed.delete(target);
    }
    disconnect() {
      this.observed.clear();
    }
  }
  /** Shows the rows of these messages, and only those. */
  const show = (ids: number[]) =>
    act(async () => {
      for (const observer of Observer.all)
        observer.callback(
          [...observer.observed].map((target) => {
            const id = (target as { messageId?: number }).messageId;
            const on = id !== undefined && ids.includes(id);
            return {
              target,
              isIntersecting: on,
              intersectionRatio: on ? 1 : 0,
              rootBounds: null,
              intersectionRect: { height: 0 },
            };
          }),
        );
    });
  const reads = (client: FakeChatClient) =>
    client.sent
      .filter((sent) => sent.type === "read")
      .map((sent) => (sent as { lastReadMsgId: number }).lastReadMsgId);

  async function mountObserved(client: FakeChatClient, history: Message[]) {
    Observer.all = [];
    vi.stubGlobal("IntersectionObserver", Observer);
    client.answerGetMessages = async () => ({
      messages: history,
      hasMore: false,
    });
    await act(async () => {
      renderer = create(tree(client, "alice", { channelId: "room" }), {
        createNodeMock: (element) => ({
          messageId: (element.props as Record<string, unknown>)[
            "data-message-id"
          ],
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
          scrollTo() {},
        }),
      });
    });
  }

  it("marks only the rows on screen, never one scrolled away", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const from = (id: number) => makeMessage(id, { senderId: "bob" });
    await mountObserved(client, [from(3), from(5), from(9)]);
    expect(reads(client)).toEqual([]);
    await show([3, 5]);
    expect(reads(client)).toEqual([5]);
    await show([9]);
    expect(reads(client)).toEqual([5, 9]);
  });

  it("marks nothing while the page is hidden, and what is on screen when it returns", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const page = Object.assign(new EventTarget(), {
      visibilityState: "hidden",
    });
    vi.stubGlobal("document", page);
    await mountObserved(client, [makeMessage(4, { senderId: "bob" })]);
    await show([4]);
    expect(reads(client)).toEqual([]);
    page.visibilityState = "visible";
    await act(async () => page.dispatchEvent(new Event("visibilitychange")));
    expect(reads(client)).toEqual([4]);
  });

  it("sends nothing when the page returns after the host turned automatic reads off", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const page = Object.assign(new EventTarget(), {
      visibilityState: "hidden",
    });
    vi.stubGlobal("document", page);
    await mountObserved(client, [makeMessage(4, { senderId: "bob" })]);
    await show([4]);
    await act(async () => {
      renderer!.update(
        tree(client, "alice", { channelId: "room", markAsRead: false }),
      );
    });
    page.visibilityState = "visible";
    await act(async () => page.dispatchEvent(new Event("visibilitychange")));
    expect(reads(client)).toEqual([]);
  });

  it("marks nothing when the only stored message is not for this user", async () => {
    const client = chatClient();
    signIn(client, "alice");
    client.answerGetMessages = async () => ({
      messages: [
        makeMessage(12, {
          senderId: "bob",
          metadata: { visible_to: ["carol"] },
        }),
      ],
      hasMore: false,
    });
    await act(async () => {
      renderer = create(tree(client, "alice", { channelId: "room" }));
    });
    expect(reads(client)).toEqual([]);
  });

  it("offers older history while the first page holds only messages for others", async () => {
    const client = chatClient();
    signIn(client, "alice");
    client.answerGetMessages = async (_channelId, params) =>
      params.before === undefined
        ? {
            messages: [
              makeMessage(12, {
                senderId: "bob",
                metadata: { visible_to: ["carol"] },
              }),
            ],
            hasMore: true,
          }
        : {
            messages: [makeMessage(2, { senderId: "bob", content: "Older" })],
            hasMore: false,
          };
    await act(async () => {
      renderer = create(tree(client, "alice", { channelId: "room" }));
    });
    const root = renderer!.root;
    expect(testId(root, "load-earlier")).toHaveLength(1);
    await act(async () => byName(root, "Load more").props["onClick"]());
    expect(testId(root, "message-row").map(renderedText).join(" ")).toContain(
      "Older",
    );
  });
});
