import React, { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
} from "react-test-renderer";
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
import { createChatFragment } from "../fragment/createChatFragment";
import type { ChatFragmentProps } from "../fragment/types";
import { useUserNames } from "../hooks/useUserNames";
import type { PickResult } from "../platform/types";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { byLabel, hostNodes } from "./helpers/queries";

/** The latest FlatList props, so a test can say which rows are on screen. */
const list: { props?: Record<string, any> } = {};

vi.mock("react-native", async (importOriginal) => {
  const mod = await importOriginal<Record<string, unknown>>();
  const FlatList = (props: Record<string, any>) => {
    list.props = props;
    return React.createElement(
      "FlatList",
      null,
      ...(props.data as unknown[]).map((item, index) =>
        React.createElement(
          React.Fragment,
          { key: props.keyExtractor(item) },
          props.renderItem({ item, index }),
        ),
      ),
    );
  };
  return { ...mod, FlatList };
});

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
  participants: [member("alice"), member("bob")],
  metadata: {},
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  unreadCount: 0,
});

function chatClient() {
  const client = new FakeChatClient("alice");
  client.connectionState = "connected";
  client.answerGetMessages = async () => ({ messages: [], hasMore: false });
  return client;
}
function signIn(client: FakeChatClient, userId: string) {
  client.answerConnect = async () => {
    if (client.userId === userId) return;
    client.userId = userId;
    client.emit("identityReset", "switched");
  };
}
const sends = (client: FakeChatClient) =>
  client.sent.filter((sent) => sent.type === "message.send");
const withTestId = (root: ReactTestInstance, testID: string) =>
  hostNodes(root).filter((node) => node.props["testID"] === testID);

const Fragment = createChatFragment();

function view(
  client: FakeChatClient,
  userId: string,
  props: Partial<ChatFragmentProps> & { channel: Channel },
  platformServices?: Parameters<
    typeof KithwireChatProvider
  >[0]["platformServices"],
) {
  return (
    <KithwireChatProvider
      client={client}
      userId={userId}
      platformServices={platformServices}
    >
      <Fragment {...props} />
    </KithwireChatProvider>
  );
}

const write = (root: ReactTestInstance, text: string) =>
  act(async () => {
    withTestId(root, "message-input")[0]!.props["onChangeText"](text);
  });
const pressSend = (root: ReactTestInstance) =>
  act(async () => {
    byLabel(root, "Send message").props["onPress"]();
  });

describe("a mounted fragment across users and channels", () => {
  it("counts live presence only for the current members and signed-in user", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const channel = channelOf("room");
    channel.participants = channel.participants.map((participant) => ({
      ...participant,
      isOnline: false,
      presenceKnown: false,
    }));
    const online = () =>
      withTestId(renderer!.root, "header-online").map((node) =>
        node.children.join(""),
      );
    await act(async () => {
      renderer = create(view(client, "alice", { channel }));
    });
    act(() => {
      client.emit("presence", "carol", "online");
      client.emit("presence", "bob", "online");
    });
    expect(online()).toEqual([]);
    act(() => client.emit("presence", "alice", "online"));
    expect(online()).toEqual(["2 online"]);
    act(() => client.emit("presence", "bob", "offline"));
    expect(online()).toEqual(["1 online"]);

    signIn(client, "bob");
    await act(async () => {
      renderer!.update(view(client, "bob", { channel }));
    });
    expect(online()).toEqual([]);
  });

  it("drops a send whose onBeforeSendMessage answers after another user signed in", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const held = deferred<SendMessageParams>();
    const props = {
      channel: channelOf("alice-room"),
      onBeforeSendMessage: () => held.promise,
    };
    await act(async () => {
      renderer = create(view(client, "alice", props));
    });
    await write(renderer!.root, "Alice's private note");
    await pressSend(renderer!.root);
    signIn(client, "bob");
    await act(async () => {
      renderer!.update(
        view(client, "bob", { ...props, channel: channelOf("bob-room") }),
      );
    });
    await act(async () => held.resolve({ content: "Alice's private note" }));
    expect(sends(client)).toEqual([]);
  });

  it("starts the next channel with an empty draft", async () => {
    const client = chatClient();
    signIn(client, "alice");
    await act(async () => {
      renderer = create(view(client, "alice", { channel: channelOf("first") }));
    });
    await write(renderer!.root, "half a thought");
    await act(async () => {
      renderer!.update(view(client, "alice", { channel: channelOf("second") }));
    });
    expect(withTestId(renderer!.root, "message-input")[0]!.props["value"]).toBe(
      "",
    );
  });

  it("neither reads nor posts a file picked after the channel changed", async () => {
    const client = chatClient();
    signIn(client, "alice");
    const picked = deferred<PickResult>();
    const unused = () => Promise.reject(new Error("unused"));
    const services = {
      file: {
        pickDocument: () => picked.promise,
        pickImage: unused,
        downloadFile: unused,
      },
    };
    const fetcher = vi.fn(async () => ({ blob: async () => new Blob(["x"]) }));
    vi.stubGlobal("fetch", fetcher);
    await act(async () => {
      renderer = create(
        view(client, "alice", { channel: channelOf("first") }, services),
      );
    });
    await act(async () =>
      withTestId(renderer!.root, "attach-button")[0]!.props["onPress"](),
    );
    await act(async () => {
      renderer!.update(
        view(client, "alice", { channel: channelOf("second") }, services),
      );
    });
    await act(async () =>
      picked.resolve({
        status: "picked",
        file: { uri: "file:///late.pdf", fileName: "late.pdf", fileSize: 1 },
      }),
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(client.sent.filter((s) => s.type === "upload.request")).toEqual([]);
    expect(client.sent.filter((s) => s.type === "file.send")).toEqual([]);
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
        view(client, "alice", {
          channel: channelOf("room"),
          onMessageSent: (m: Message) => outcomes.push(`sent ${m.id}`),
          onSendFailed: (e: Error) => outcomes.push(`failed ${e.message}`),
        }),
      );
    });
    await write(renderer!.root, "Try me");
    await pressSend(renderer!.root);
    refuse = false;
    await act(async () =>
      withTestId(renderer!.root, "message-retry")[0]!.props["onPress"](),
    );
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
    const tree = (userId: string) => (
      <KithwireChatProvider client={client} userId={userId}>
        <Probe />
      </KithwireChatProvider>
    );
    await act(async () => {
      renderer = create(tree("alice"));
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
      renderer!.update(tree("bob"));
    });
    expect(seen.slice(before)).not.toContain("Carol (Alice's contact)");
  });
});

describe("read receipts from what the user can see", () => {
  const from = (id: number) => makeMessage(id, { senderId: "bob" });
  const reads = (client: FakeChatClient) =>
    client.sent
      .filter((sent) => sent.type === "read")
      .map((sent) => (sent as { lastReadMsgId: number }).lastReadMsgId);
  /** Says these messages' rows, and only those, are on screen. */
  const show = (ids: number[]) =>
    act(async () => {
      const data = (list.props?.["data"] ?? []) as Array<{
        kind: string;
        message?: Message;
      }>;
      list.props?.["onViewableItemsChanged"]?.({
        viewableItems: data
          .filter((item) => item.message && ids.includes(item.message.id))
          .map((item, index) => ({ item, index, isViewable: true })),
        changed: [],
      });
    });

  async function mountWith(
    client: FakeChatClient,
    history: Message[],
    props: Partial<ChatFragmentProps> = {},
  ) {
    client.answerGetMessages = async () => ({
      messages: history,
      hasMore: false,
    });
    await act(async () => {
      renderer = create(
        view(client, "alice", { channel: channelOf("room"), ...props }),
      );
    });
  }

  it("marks only the rows on screen, never one scrolled away", async () => {
    const client = chatClient();
    signIn(client, "alice");
    await mountWith(client, [from(3), from(5), from(9)]);
    expect(reads(client)).toEqual([]);
    await show([3, 5]);
    expect(reads(client)).toEqual([5]);
    await show([9]);
    expect(reads(client)).toEqual([5, 9]);
  });

  it("marks nothing behind another screen, and what is on screen when focused again", async () => {
    const client = chatClient();
    signIn(client, "alice");
    await mountWith(client, [from(4)], { focused: false });
    await show([4]);
    expect(reads(client)).toEqual([]);
    await act(async () => {
      renderer!.update(
        view(client, "alice", { channel: channelOf("room"), focused: true }),
      );
    });
    expect(reads(client)).toEqual([4]);
  });

  it("marks nothing when the only stored message is not for this user", async () => {
    const client = chatClient();
    signIn(client, "alice");
    await mountWith(client, [
      makeMessage(12, { senderId: "bob", metadata: { visible_to: ["carol"] } }),
    ]);
    await show([12]);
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
        : { messages: [from(2)], hasMore: false };
    await act(async () => {
      renderer = create(view(client, "alice", { channel: channelOf("room") }));
    });
    const loadMore = withTestId(renderer!.root, "load-more");
    expect(loadMore).toHaveLength(1);
    await act(async () => loadMore[0]!.props["onPress"]());
    expect(
      client.sent.filter((sent) => sent.type === "get.messages"),
    ).toHaveLength(2);
  });
});
