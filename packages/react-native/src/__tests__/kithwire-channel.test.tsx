import { AccessibilityInfo, AppState, Text } from "react-native";
import React, { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
} from "react-test-renderer";
import type { Channel, Message, Participant } from "@kithwire/chat-core";
import { HttpResponseError } from "@kithwire/chat-core";
import {
  deferred,
  FakeChatClient,
  makeMessage,
} from "@kithwire/chat-core/testing";
import {
  KithwireChannel,
  type KithwireChannelProps,
} from "../components/KithwireChannel";
import type { CardRenderProps } from "../components/cards/types";
import type { ChatInputProps } from "../modules/types";
import type { PickResult, PlatformServices } from "../platform/types";
import {
  KithwireChatProvider,
  type KithwireChatProviderProps,
} from "../providers/KithwireChatProvider";
import { byLabel, hostNodes, visibleTexts } from "./helpers/queries";

// The package's FlatList stand-in ignores its props; this one renders rows
// and reports every one of them as on screen.
vi.mock("react-native", async (importOriginal) => {
  const mod = await importOriginal<Record<string, unknown>>();
  const FlatList = (props: Record<string, any>) => {
    const data = props.data as unknown[];
    React.useEffect(() => {
      props.onViewableItemsChanged?.({
        viewableItems: data.map((item, index) => ({
          item,
          index,
          key: props.keyExtractor(item),
          isViewable: true,
        })),
        changed: [],
      });
    });
    return React.createElement(
      "FlatList",
      null,
      props.ListHeaderComponent ?? null,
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

/** The test double's `AppState`, which also plays foreground changes. */
const appState = AppState as unknown as { set(state: string): void };

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  appState.set("active");
  vi.unstubAllGlobals();
});

const participant = (userId: string, isAgent = false): Participant => ({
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
  participants: [
    participant("u1"),
    participant("user-7f3a"),
    participant("agent-eve", true),
  ],
  metadata: { name: "Front desk" },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  unreadCount: 0,
};

/** A stored message from the other member, as the socket delivers it. */
const fromBob = (id: number, overrides: Partial<Message> = {}) =>
  makeMessage(id, {
    senderId: "user-7f3a",
    sender: { userId: "user-7f3a", nickname: "Bob" },
    ...overrides,
  });

function chatClient(history: Message[] = []) {
  const client = new FakeChatClient("u1");
  client.connectionState = "connected";
  client.answerGetChannel = async () => channel;
  client.answerGetMessages = async () => ({
    messages: history,
    hasMore: false,
  });
  return client;
}

async function mount(
  client: FakeChatClient,
  props: Partial<KithwireChannelProps> = {},
  provider: Partial<KithwireChatProviderProps> = {},
) {
  act(() => renderer?.unmount());
  await act(async () => {
    renderer = create(
      <KithwireChatProvider client={client} userId="u1" {...provider}>
        <KithwireChannel channelId="ch1" {...props} />
      </KithwireChatProvider>,
    );
  });
  return renderer!.root;
}

const withTestId = (root: ReactTestInstance, testID: string) =>
  hostNodes(root).filter((node) => node.props["testID"] === testID);
const textsOf = (root: ReactTestInstance, testID: string) =>
  withTestId(root, testID).flatMap(visibleTexts);
const pressTestId = (root: ReactTestInstance, testID: string) =>
  act(async () => {
    withTestId(root, testID)[0]!.props["onPress"]();
  });
const write = (root: ReactTestInstance, text: string) =>
  act(async () => {
    withTestId(root, "message-input")[0]!.props["onChangeText"](text);
  });
const pressSend = (root: ReactTestInstance) =>
  act(async () => {
    byLabel(root, "Send message").props["onPress"]();
  });

type Sent = FakeChatClient["sent"][number];
const sentOfType = <T extends Sent["type"]>(client: FakeChatClient, type: T) =>
  client.sent.filter(
    (sent): sent is Extract<Sent, { type: T }> => sent.type === type,
  );

/** Platform services whose document picker answers `pick`. */
function servicesPicking(pick: () => Promise<PickResult>): PlatformServices {
  const unused = () => Promise.reject(new Error("not used in this test"));
  return {
    file: { pickImage: unused, pickDocument: pick, downloadFile: unused },
    notification: { showLocalNotification: unused },
    clipboard: { setString: () => {}, getString: unused },
    media: { compressImage: unused, getVideoThumbnail: unused },
  };
}

describe("KithwireChannel", () => {
  it("keeps a way back after denial and does not offer a dead retry after session expiry", async () => {
    const client = chatClient();
    client.answerGetChannel = async () => {
      throw new Error("HTTP 403");
    };
    const onBack = vi.fn();
    const root = await mount(client, { onBack });
    expect(withTestId(root, "channel-retry")).toHaveLength(1);
    expect(withTestId(root, "header-back")).toHaveLength(1);
    await act(async () => client.emit("connectionState", "unauthorized"));
    expect(withTestId(root, "channel-retry")).toHaveLength(0);
    expect(visibleTexts(root)).toContain("Session ended. Sign in again.");
    expect(visibleTexts(root)).not.toContain(
      "This conversation can't be shown",
    );
    await pressTestId(root, "header-back");
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("shows the channel's header and history from nothing but its id", async () => {
    const root = await mount(chatClient([fromBob(7, { content: "Morning" })]));
    expect(textsOf(root, "header-title")).toEqual(["Front desk"]);
    expect(visibleTexts(root)).toEqual(
      expect.arrayContaining(["Bob", "Morning", "3 participants"]),
    );
    expect(withTestId(root, "chat-input")).toHaveLength(1);
  });

  it("shows the channel once the connection returns after a load that failed on the network, and offers a retry", async () => {
    const client = chatClient();
    let fail = true;
    client.answerGetChannel = async () => {
      if (fail) throw new TypeError("fetch failed");
      return channel;
    };
    const root = await mount(client);
    expect(withTestId(root, "channel-unavailable")).toHaveLength(1);
    fail = false;
    await act(async () => client.emit("connectionState", "reconnecting"));
    await act(async () => client.emit("connectionState", "connected"));
    expect(textsOf(root, "header-title")).toEqual(["Front desk"]);

    const refused = chatClient();
    let refuse = true;
    refused.answerGetChannel = async () => {
      if (refuse) throw new Error("HTTP 503");
      return channel;
    };
    const again = await mount(refused);
    refuse = false;
    await pressTestId(again, "channel-retry");
    expect(textsOf(again, "header-title")).toEqual(["Front desk"]);
  });

  it("shows a read a peer made while the connection was away", async () => {
    const client = chatClient([makeMessage(9, { senderId: "u1" })]);
    let stored: Array<{ userId: string; lastReadMsgId: number }> = [];
    client.answerReadReceipts = async () => stored;
    const root = await mount(client);
    expect(textsOf(root, "message-status")[0]).toContain("Sent");
    await act(async () => client.emit("connectionState", "reconnecting"));
    stored = [{ userId: "user-7f3a", lastReadMsgId: 9 }];
    await act(async () => client.emit("connectionState", "connected"));
    expect(textsOf(root, "message-status")[0]).toContain("Read");
  });

  it("takes the conversation down when a reload after a lost connection is refused", async () => {
    const client = chatClient([fromBob(3, { content: "Before" })]);
    const root = await mount(client);
    expect(withTestId(root, "chat-input")).toHaveLength(1);
    client.answerGetChannel = async () => {
      throw new HttpResponseError(403, '{"error":"Forbidden"}');
    };
    await act(async () => client.emit("connectionState", "reconnecting"));
    await act(async () => client.emit("connectionState", "connected"));
    expect(withTestId(root, "chat-input")).toHaveLength(0);
    expect(withTestId(root, "channel-unavailable")).toHaveLength(1);
    expect(textsOf(root, "channel-unavailable").join(" ")).not.toContain(
      "Before",
    );
  });

  it("waits for the channel, and says so when it cannot be shown", async () => {
    const client = chatClient();
    const pending = deferred<Channel>();
    client.answerGetChannel = () => pending.promise;
    const root = await mount(client);
    expect(textsOf(root, "channel-loading")).toEqual(["Loading..."]);
    expect(withTestId(root, "chat-input")).toHaveLength(0);
    await act(async () => pending.reject(new Error("403")));
    expect(textsOf(root, "channel-unavailable")[0]).toBe(
      "This conversation can't be shown",
    );
  });

  it("offers to load the messages again when they could not be loaded", async () => {
    const client = chatClient();
    let attempts = 0;
    client.answerGetMessages = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
      return { messages: [fromBob(3, { content: "Back" })], hasMore: false };
    };
    const root = await mount(client);
    expect(textsOf(root, "message-list-error")).toContain(
      "Messages couldn't be loaded",
    );
    await pressTestId(root, "message-list-retry");
    expect(visibleTexts(root)).toContain("Back");
  });

  it("sends what the user writes, shows it at once and reports the outcome", async () => {
    const client = chatClient();
    const stored: Message[] = [];
    const root = await mount(client, {
      onBeforeSendMessage: async (params) => ({
        ...params,
        metadata: { source: "app" },
      }),
      onMessageSent: (message) => stored.push(message),
    });
    await write(root, "  Hello there ");
    await pressSend(root);
    expect(sentOfType(client, "message.send")).toMatchObject([
      {
        channelId: "ch1",
        params: { content: "Hello there", metadata: { source: "app" } },
      },
    ]);
    expect(visibleTexts(root)).toContain("Hello there");
    expect(stored.map((message) => message.content)).toEqual(["Hello there"]);
  });

  it("offers a failed send again, and reports the failure", async () => {
    const announceSpy = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    const client = chatClient();
    let refuse = true;
    client.answerSend = async (local) => {
      if (refuse) throw new Error("refused");
      return { ...local, id: 31, sendingStatus: "sent" };
    };
    const failures: string[] = [];
    const root = await mount(client, {
      onSendFailed: (error) => failures.push(error.message),
    });
    await write(root, "Try me");
    await pressSend(root);
    expect(failures).toEqual(["refused"]);
    expect(textsOf(root, "message-status")[0]).toContain("Failed");
    expect(announceSpy).toHaveBeenCalledWith("Message failed to send");
    expect(announceSpy).not.toHaveBeenCalledWith("Message sent");
    refuse = false;
    announceSpy.mockClear();
    await pressTestId(root, "message-retry");
    expect(sentOfType(client, "message.send")).toHaveLength(2);
    expect(textsOf(root, "message-status")[0]).toContain("Sent");
    expect(announceSpy).toHaveBeenCalledWith("Message sent");
    announceSpy.mockRestore();
  });

  it("tells the others while the user types, and stops when the draft is sent", async () => {
    const client = chatClient();
    const root = await mount(client);
    await write(root, "H");
    await write(root, "Hi");
    expect(sentOfType(client, "typing.start")).toHaveLength(1);
    await pressSend(root);
    expect(sentOfType(client, "typing.stop")).toHaveLength(1);
  });

  it("sets apart a typing participant named You", async () => {
    const client = chatClient();
    const root = await mount(
      client,
      {},
      {
        resolveUserName: (id) => (id === "user-7f3a" ? "You" : undefined),
      },
    );
    await act(async () => client.emit("typing", "ch1", "user-7f3a", true));
    expect(textsOf(root, "typing-indicator").join(" ")).toContain(
      "You (another participant) is typing",
    );
  });

  it("names who is typing, and never shows a user id", async () => {
    const client = chatClient();
    const root = await mount(client);
    await act(async () => client.emit("typing", "ch1", "user-7f3a", true));
    expect(textsOf(root, "typing-indicator")).toEqual(["Someone is typing…"]);
    await act(async () => client.emit("message", fromBob(8)));
    expect(textsOf(root, "typing-indicator")).toEqual(["Bob is typing…"]);
    await act(async () => client.emit("typing", "ch1", "user-7f3a", false));
    expect(withTestId(root, "typing-indicator")).toHaveLength(0);
    expect(visibleTexts(root).join(" ")).not.toContain("user-7f3a");
  });

  it("prefers the host's own names over the ones messages carry", async () => {
    const client = chatClient([fromBob(7)]);
    const root = await mount(
      client,
      {},
      {
        resolveUserName: (userId) =>
          userId === "user-7f3a" ? "Robert Lee" : undefined,
      },
    );
    await act(async () => client.emit("typing", "ch1", "user-7f3a", true));
    expect(textsOf(root, "typing-indicator")).toEqual([
      "Robert Lee is typing…",
    ]);
    expect(textsOf(root, "sender-name")).toEqual(["Robert Lee"]);
  });

  it("stops showing a nickname its user cleared, on rows already shown", async () => {
    const client = chatClient([fromBob(7, { content: "Morning" })]);
    const root = await mount(client);
    expect(textsOf(root, "sender-name")).toEqual(["Bob"]);
    await act(async () =>
      client.emit(
        "message",
        fromBob(8, {
          content: "Later",
          sender: { userId: "user-7f3a", nickname: "user-7f3a" },
        }),
      ),
    );
    expect(visibleTexts(root)).toContain("Later");
    expect(visibleTexts(root)).not.toContain("Bob");
    expect(visibleTexts(root).join(" ")).not.toContain("user-7f3a");
  });

  it("marks the newest message from someone else as read, once", async () => {
    const client = chatClient([fromBob(7), makeMessage(9, { senderId: "u1" })]);
    await mount(client);
    expect(sentOfType(client, "read")).toEqual([
      { type: "read", channelId: "ch1", lastReadMsgId: 7 },
    ]);
    await act(async () => client.emit("message", fromBob(12)));
    expect(
      sentOfType(client, "read").map((sent) => sent.lastReadMsgId),
    ).toEqual([7, 12]);
  });

  it("reads nothing while the app is in the background, and catches up when it returns", async () => {
    const client = chatClient([fromBob(7)]);
    appState.set("background");
    await mount(client);
    expect(sentOfType(client, "read")).toEqual([]);
    await act(async () => appState.set("active"));
    expect(
      sentOfType(client, "read").map((sent) => sent.lastReadMsgId),
    ).toEqual([7]);
  });

  it("sends nothing on return when the host turned automatic reads off while away", async () => {
    const client = chatClient([fromBob(7)]);
    appState.set("background");
    await mount(client);
    await act(async () => {
      renderer!.update(
        <KithwireChatProvider client={client} userId="u1">
          <KithwireChannel channelId="ch1" markAsRead={false} />
        </KithwireChatProvider>,
      );
    });
    await act(async () => appState.set("active"));
    expect(sentOfType(client, "read")).toEqual([]);
  });

  it("leaves read receipts to the host when told to", async () => {
    const client = chatClient([fromBob(7)]);
    await mount(client, { markAsRead: false });
    expect(sentOfType(client, "read")).toEqual([]);
  });

  it("shows an own message as read once another participant has read it", async () => {
    const client = chatClient([makeMessage(9, { senderId: "u1" })]);
    const root = await mount(client);
    expect(textsOf(root, "message-status")[0]).toContain("Sent");
    await act(async () => client.emit("read", "ch1", "user-7f3a", 9));
    expect(textsOf(root, "message-status")[0]).toContain("Read");
  });

  it("picks a file with the provider's file service, uploads it and posts it", async () => {
    const client = chatClient();
    client.answerUploadUrl = async () => ({
      uploadUrl: "https://storage.example/put",
      storageKey: "uploads/u1/k",
      expiresAt: "",
    });
    client.answerFileMessage = async () =>
      makeMessage(40, { senderId: "u1", type: "file", content: "notes.pdf" });
    const bytes = new Blob(["hello"]);
    const puts: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return { blob: async () => bytes };
      puts.push({ url, init });
      return { ok: true, status: 200 };
    });
    const platformServices = servicesPicking(async () => ({
      status: "picked",
      file: {
        uri: "file:///notes.pdf",
        fileName: "notes.pdf",
        fileSize: 5,
        mimeType: "application/pdf",
      },
    }));
    const root = await mount(client, {}, { platformServices });
    await pressTestId(root, "attach-button");
    await pressTestId(root, "attach-document");
    expect(puts).toMatchObject([
      {
        url: "https://storage.example/put",
        init: {
          method: "PUT",
          headers: { "Content-Type": "application/pdf" },
          body: bytes,
        },
      },
    ]);
    expect(sentOfType(client, "file.send")).toEqual([
      {
        type: "file.send",
        channelId: "ch1",
        params: {
          clientMsgId: expect.any(String),
          content: "notes.pdf",
          attachments: [
            {
              storageKey: "uploads/u1/k",
              fileName: "notes.pdf",
              mimeType: "application/pdf",
              fileSize: 5,
            },
          ],
        },
      },
    ]);
  });

  it("posts nothing on storage refusal and retries without reopening the picker", async () => {
    const client = chatClient();
    client.answerUploadUrl = async () => ({
      uploadUrl: "https://storage.example/put",
      storageKey: "uploads/u1/k",
      expiresAt: "",
    });
    let restored = false;
    client.answerFileMessage = async () => makeMessage(41, { type: "file" });
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? { ok: restored, status: restored ? 200 : 403 }
        : { blob: async () => new Blob(["hello"]) },
    );
    const platformServices = servicesPicking(async () => ({
      status: "picked",
      file: { uri: "file:///x.pdf", fileName: "x.pdf", fileSize: 5 },
    }));
    const root = await mount(client, {}, { platformServices });
    await pressTestId(root, "attach-button");
    await pressTestId(root, "attach-document");
    expect(sentOfType(client, "file.send")).toEqual([]);
    expect(textsOf(root, "upload-error")).toEqual(["Upload failed"]);
    restored = true;
    await pressTestId(root, "upload-retry");
    expect(sentOfType(client, "file.send")).toHaveLength(1);
    expect(withTestId(root, "upload-error")).toHaveLength(0);
    expect(withTestId(root, "upload-retry")).toHaveLength(0);
  });

  it("says when a file could not be picked, and has no attach button without a file service", async () => {
    const client = chatClient();
    const platformServices = servicesPicking(() =>
      Promise.reject(new Error("picker missing")),
    );
    const root = await mount(client, {}, { platformServices });
    await pressTestId(root, "attach-button");
    await pressTestId(root, "attach-document");
    expect(textsOf(root, "upload-error")).toEqual(["Upload failed"]);
    const off = await mount(
      client,
      { attachments: false },
      { platformServices },
    );
    expect(withTestId(off, "attach-button")).toHaveLength(0);
    const bare = await mount(client);
    expect(withTestId(bare, "attach-button")).toHaveLength(0);
  });

  it("shows the connection banner, and closes the composer only when the session ended", async () => {
    const client = chatClient();
    const root = await mount(client);
    expect(withTestId(root, "connection-banner")).toHaveLength(0);
    await act(async () => client.emit("connectionState", "reconnecting"));
    expect(textsOf(root, "connection-banner")).toEqual(["Reconnecting..."]);
    expect(withTestId(root, "message-input")[0]!.props["editable"]).toBe(true);
    await act(async () => client.emit("connectionState", "unauthorized"));
    expect(withTestId(root, "message-input")[0]!.props["editable"]).toBe(false);
  });

  it("takes a header or a composer from the host, or shows no composer at all", async () => {
    const client = chatClient();
    const Header = () => <Text testID="own-header">Own header</Text>;
    const Input = ({ onSend }: ChatInputProps) => (
      <Text
        testID="quick-reply"
        onPress={() => onSend({ content: "Quick reply" })}
      >
        Quick reply
      </Text>
    );
    const root = await mount(client, { modules: { Header, Input } });
    expect(textsOf(root, "own-header")).toEqual(["Own header"]);
    expect(withTestId(root, "chat-header")).toHaveLength(0);
    expect(withTestId(root, "chat-input")).toHaveLength(0);
    await pressTestId(root, "quick-reply");
    expect(sentOfType(client, "message.send")).toMatchObject([
      { params: { content: "Quick reply" } },
    ]);
    const readOnly = await mount(client, { readOnly: true });
    expect(withTestId(readOnly, "chat-input")).toHaveLength(0);
  });

  it("calls the host back from the header's back button", async () => {
    let went = 0;
    const root = await mount(chatClient(), { onBack: () => (went += 1) });
    await pressTestId(root, "header-back");
    expect(went).toBe(1);
  });
});

describe("KithwireChannel cards", () => {
  const card = (id: number, overrides: Partial<Message>) =>
    makeMessage(id, {
      type: "custom",
      customType: "poll",
      content: "",
      ...overrides,
    });
  const seen: Array<Pick<CardRenderProps, "messageId" | "senderIsAgent">> = [];
  const Poll = ({ messageId, senderIsAgent }: CardRenderProps) => {
    seen.push({ messageId, senderIsAgent });
    return <Text testID="poll">{`poll ${messageId}`}</Text>;
  };

  it("tells a card whether its sender is an Agent from the participant, not from what the message claims", async () => {
    seen.length = 0;
    const history = [
      card(1, { senderId: "user-7f3a", metadata: { agent: true } }),
      card(2, { senderId: "agent-eve" }),
    ];
    const root = await mount(
      chatClient(history),
      {},
      { cardRenderers: { poll: Poll } },
    );
    expect(textsOf(root, "poll")).toEqual(["poll 1", "poll 2"]);
    expect(seen.find((props) => props.messageId === 1)?.senderIsAgent).toBe(
      false,
    );
    expect(seen.find((props) => props.messageId === 2)?.senderIsAgent).toBe(
      true,
    );
  });

  it("follows a changed Agent designation on a mounted channel", async () => {
    seen.length = 0;
    const client = chatClient([card(1, { senderId: "user-7f3a" })]);
    await mount(client, {}, { cardRenderers: { poll: Poll } });
    const latest = () =>
      seen.filter((props) => props.messageId === 1).at(-1)?.senderIsAgent;
    expect(latest()).toBe(false);
    await act(async () =>
      client.emit("participantUpdated", "ch1", "user-7f3a", "member", {
        ...participant("user-7f3a", true),
      }),
    );
    expect(latest()).toBe(true);
    await act(async () =>
      client.emit("participantUpdated", "ch1", "user-7f3a", "member", {
        ...participant("user-7f3a"),
      }),
    );
    expect(latest()).toBe(false);
  });

  it("renders its own card renderers over the provider's, and the provider's for the rest", async () => {
    const history = [
      card(1, { senderId: "agent-eve" }),
      card(2, { senderId: "agent-eve", customType: "invoice" }),
    ];
    const root = await mount(
      chatClient(history),
      {
        cardRenderers: { poll: () => <Text testID="poll">channel poll</Text> },
      },
      {
        cardRenderers: {
          poll: Poll,
          invoice: () => <Text testID="invoice">provider invoice</Text>,
        },
      },
    );
    expect(textsOf(root, "poll")).toEqual(["channel poll"]);
    expect(textsOf(root, "invoice")).toEqual(["provider invoice"]);
  });
});
