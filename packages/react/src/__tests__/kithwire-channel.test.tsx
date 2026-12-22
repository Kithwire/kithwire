import { act } from "react";
import {
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
} from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
} from "../components/KithwireChannel/index";
import type { CardRenderProps } from "../components/cards/types";
import {
  KithwireChatProvider,
  type KithwireChatProviderProps,
} from "../providers/KithwireChatProvider";
import { byName, byRole, renderedText } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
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
  await act(async () => {
    renderer = create(
      <KithwireChatProvider client={client} userId="u1" {...provider}>
        <KithwireChannel channelId="ch1" {...props} />
      </KithwireChatProvider>,
    );
  });
  return renderer!.root;
}

const testId = (root: ReactTestInstance, id: string) =>
  root.findAll(
    (node) => typeof node.type === "string" && node.props["data-testid"] === id,
  );
const text = (root: ReactTestInstance, id: string) =>
  testId(root, id).map(renderedText);

async function write(root: ReactTestInstance, value: string) {
  await act(async () => {
    testId(root, "input-field")[0]!.props["onChange"]({
      target: { value, style: {}, scrollHeight: 24 },
    });
  });
}
const press = (node: ReactTestInstance) =>
  act(async () => {
    node.props["onClick"]();
  });

type Sent = FakeChatClient["sent"][number];
const sentOfType = <T extends Sent["type"]>(client: FakeChatClient, type: T) =>
  client.sent.filter(
    (sent): sent is Extract<Sent, { type: T }> => sent.type === type,
  );

describe("KithwireChannel", () => {
  it("shows the channel's header and history from nothing but its id", async () => {
    const client = chatClient([fromBob(7, { content: "Morning" })]);
    const root = await mount(client);
    expect(text(root, "header-title")).toEqual(["Front desk"]);
    expect(text(root, "message-row").join(" ")).toContain("Morning");
    expect(text(root, "message-row").join(" ")).toContain("Bob");
    expect(testId(root, "message-input")).toHaveLength(1);
  });

  it("shows the channel once the connection returns after a load that failed on the network, and offers a retry", async () => {
    const client = chatClient();
    let fail = true;
    client.answerGetChannel = async () => {
      if (fail) throw new TypeError("fetch failed");
      return channel;
    };
    const root = await mount(client);
    expect(testId(root, "channel-unavailable")).toHaveLength(1);
    fail = false;
    await act(async () => client.emit("connectionState", "reconnecting"));
    await act(async () => client.emit("connectionState", "connected"));
    expect(text(root, "header-title")).toEqual(["Front desk"]);

    const refused = chatClient();
    let refuse = true;
    refused.answerGetChannel = async () => {
      if (refuse) throw new Error("HTTP 503");
      return channel;
    };
    const again = await mountAgain(refused, {});
    refuse = false;
    await press(byName(again, "Retry"));
    expect(text(again, "header-title")).toEqual(["Front desk"]);
  });

  it("shows a read a peer made while the connection was away", async () => {
    const client = chatClient([makeMessage(9, { senderId: "u1" })]);
    let stored: Array<{ userId: string; lastReadMsgId: number }> = [];
    client.answerReadReceipts = async () => stored;
    const root = await mount(client);
    expect(text(root, "message-status")[0]).toContain("Sent");
    await act(async () => client.emit("connectionState", "reconnecting"));
    stored = [{ userId: "user-7f3a", lastReadMsgId: 9 }];
    await act(async () => client.emit("connectionState", "connected"));
    expect(text(root, "message-status")[0]).toContain("Read");
  });

  it("takes the conversation down when a reload after a lost connection is refused", async () => {
    const client = chatClient([fromBob(3, { content: "Before" })]);
    const root = await mount(client);
    expect(testId(root, "message-input")).toHaveLength(1);
    client.answerGetChannel = async () => {
      throw new HttpResponseError(403, '{"error":"Forbidden"}');
    };
    await act(async () => client.emit("connectionState", "reconnecting"));
    await act(async () => client.emit("connectionState", "connected"));
    expect(testId(root, "message-input")).toHaveLength(0);
    expect(testId(root, "channel-unavailable")).toHaveLength(1);
    expect(text(root, "channel-unavailable").join(" ")).not.toContain("Before");
  });

  it("waits for the channel, and says so when it cannot be shown", async () => {
    const loading = chatClient();
    const pending = deferred<Channel>();
    loading.answerGetChannel = () => pending.promise;
    const root = await mount(loading);
    expect(testId(root, "placeholder-loading")).toHaveLength(1);
    expect(testId(root, "message-input")).toHaveLength(0);
    await act(async () => pending.reject(new Error("403")));
    expect(text(root, "channel-unavailable")[0]).toContain(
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
    expect(text(root, "messages-unavailable")[0]).toContain(
      "Messages couldn't be loaded",
    );
    await press(byName(root, "Retry"));
    expect(text(root, "message-row").join(" ")).toContain("Back");
  });

  it("sends what the user writes, shows it at once and reports the outcome", async () => {
    const client = chatClient();
    const stored: Message[] = [];
    const root = await mount(client, {
      onBeforeSendMessage: (params) => ({
        ...params,
        metadata: { source: "web" },
      }),
      onMessageSent: (message) => stored.push(message),
    });
    await write(root, "  Hello there ");
    await press(byName(root, "Send"));
    expect(sentOfType(client, "message.send")).toMatchObject([
      {
        channelId: "ch1",
        params: { content: "Hello there", metadata: { source: "web" } },
      },
    ]);
    expect(text(root, "message-row").join(" ")).toContain("Hello there");
    expect(stored.map((message) => message.content)).toEqual(["Hello there"]);
  });

  it("offers a failed send again, and reports the failure", async () => {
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
    await press(byName(root, "Send"));
    expect(failures).toEqual(["refused"]);
    expect(text(root, "message-status")[0]).toContain("Failed");
    refuse = false;
    await press(byName(root, "Retry"));
    expect(sentOfType(client, "message.send")).toHaveLength(2);
    expect(text(root, "message-status")[0]).toContain("Sent");
  });

  it("tells the others while the user types, and stops when the draft is sent", async () => {
    const client = chatClient();
    const root = await mount(client);
    await act(async () => testId(root, "input-field")[0]!.props["onBlur"]());
    expect(sentOfType(client, "typing.stop")).toHaveLength(0);
    await write(root, "H");
    await write(root, "Hi");
    expect(sentOfType(client, "typing.start")).toHaveLength(1);
    await press(byName(root, "Send"));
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
    expect(text(root, "typing-indicator").join(" ")).toContain(
      "You (another participant) is typing",
    );
  });

  it("names who is typing, and never shows a user id", async () => {
    const client = chatClient();
    const root = await mount(client);
    await act(async () => client.emit("typing", "ch1", "user-7f3a", true));
    expect(text(root, "typing-indicator")).toEqual(["Someone is typing…"]);
    await act(async () => client.emit("message", fromBob(8)));
    expect(text(root, "typing-indicator")).toEqual(["Bob is typing…"]);
    await act(async () => client.emit("typing", "ch1", "user-7f3a", false));
    expect(testId(root, "typing-indicator")).toHaveLength(0);
    expect(renderedText(root)).not.toContain("user-7f3a");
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
    expect(text(root, "typing-indicator")).toEqual(["Robert Lee is typing…"]);
    expect(text(root, "message-row").join(" ")).toContain("Robert Lee");
  });

  it("stops showing a nickname its user cleared, on rows already shown", async () => {
    const client = chatClient([fromBob(7, { content: "Morning" })]);
    const root = await mount(client);
    expect(text(root, "message-row").join(" ")).toContain("Bob");
    await act(async () =>
      client.emit(
        "message",
        fromBob(8, {
          content: "Later",
          sender: { userId: "user-7f3a", nickname: "user-7f3a" },
        }),
      ),
    );
    expect(text(root, "message-row").join(" ")).toContain("Later");
    expect(renderedText(root)).not.toContain("Bob");
    expect(renderedText(root)).not.toContain("user-7f3a");
  });

  it("shows a stand-in, not the id, for a sender it has no name for", async () => {
    const history = [
      makeMessage(5, { senderId: "user-7f3a", content: "No profile" }),
    ];
    const root = await mount(chatClient(history));
    expect(text(root, "message-row").join(" ")).toContain("Someone");
    expect(renderedText(root)).not.toContain("user-7f3a");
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

  it("leaves read receipts to the host when told to", async () => {
    const client = chatClient([fromBob(7)]);
    await mount(client, { markAsRead: false });
    expect(sentOfType(client, "read")).toEqual([]);
  });

  it("shows an own message as read once another participant has read it", async () => {
    const own = makeMessage(9, { senderId: "u1", content: "Seen?" });
    const client = chatClient([own]);
    const root = await mount(client);
    expect(text(root, "message-status")[0]).toContain("Sent");
    await act(async () => client.emit("read", "ch1", "user-7f3a", 9));
    expect(text(root, "message-status")[0]).toContain("Read");
  });

  it("uploads a picked file and posts it as a message", async () => {
    const client = chatClient();
    client.answerUploadUrl = async () => ({
      uploadUrl: "https://storage.example/put",
      storageKey: "uploads/u1/k",
      expiresAt: "",
    });
    client.answerFileMessage = async () =>
      makeMessage(40, { senderId: "u1", type: "file", content: "notes.pdf" });
    const puts: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      puts.push({ url, init });
      return { ok: true, status: 200 };
    });
    const root = await mount(client);
    const file = new File(["hello"], "notes.pdf", { type: "application/pdf" });
    await act(async () => {
      testId(root, "attach-input")[0]!.props["onChange"]({
        target: { files: [file], value: "notes.pdf" },
      });
    });
    expect(puts).toEqual([
      {
        url: "https://storage.example/put",
        init: {
          method: "PUT",
          headers: { "Content-Type": "application/pdf" },
          body: file,
        },
      },
    ]);
    expect(sentOfType(client, "file.send")).toEqual([
      {
        type: "file.send",
        channelId: "ch1",
        params: {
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

  it("posts nothing when storage refuses the upload", async () => {
    const client = chatClient();
    client.answerUploadUrl = async () => ({
      uploadUrl: "https://storage.example/put",
      storageKey: "uploads/u1/k",
      expiresAt: "",
    });
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 403 }));
    const root = await mount(client);
    await act(async () => {
      testId(root, "attach-input")[0]!.props["onChange"]({
        target: { files: [new File(["x"], "x.pdf")], value: "x.pdf" },
      });
    });
    expect(sentOfType(client, "file.send")).toEqual([]);
    expect(text(root, "upload-error")).toEqual(["Upload failed"]);
  });

  it("says when an upload failed, and has no attach button when attachments are off", async () => {
    const client = chatClient();
    client.answerUploadUrl = () => Promise.reject(new Error("too large"));
    const root = await mount(client);
    await act(async () => {
      testId(root, "attach-input")[0]!.props["onChange"]({
        target: { files: [new File(["x"], "x.bin")], value: "x.bin" },
      });
    });
    expect(text(root, "upload-error")).toEqual(["Upload failed"]);
    const without = await mountAgain(client, { attachments: false });
    expect(testId(without, "attach-btn")).toHaveLength(0);
  });

  it("shows the connection banner, and closes the composer only when the session ended", async () => {
    const client = chatClient();
    const root = await mount(client);
    expect(testId(root, "connection-status")).toHaveLength(0);
    await act(async () => client.emit("connectionState", "reconnecting"));
    expect(text(root, "connection-status")).toEqual(["Reconnecting…"]);
    expect(testId(root, "input-field")[0]!.props["disabled"]).toBe(false);
    await act(async () => client.emit("connectionState", "unauthorized"));
    expect(testId(root, "input-field")[0]!.props["disabled"]).toBe(true);
  });

  it("takes a header, a composer, or no composer at all from the host", async () => {
    const client = chatClient();
    const root = await mount(client, {
      renderHeader: ({ channel: shown }) => (
        <h1 data-testid="own-header">{`#${shown.id}`}</h1>
      ),
      renderComposer: ({ send, disabled }) => (
        <button
          type="button"
          disabled={disabled}
          onClick={() => send({ content: "Quick reply" })}
        >
          Quick reply
        </button>
      ),
    });
    expect(text(root, "own-header")).toEqual(["#ch1"]);
    expect(testId(root, "chat-header")).toHaveLength(0);
    expect(testId(root, "message-input")).toHaveLength(0);
    await press(byName(root, "Quick reply"));
    expect(sentOfType(client, "message.send")).toMatchObject([
      { params: { content: "Quick reply" } },
    ]);
    const readOnly = await mountAgain(client, { readOnly: true });
    expect(testId(readOnly, "message-input")).toHaveLength(0);
    expect(byRole(readOnly, "button")).toHaveLength(0);
  });

  it("calls the host back from the header's back button", async () => {
    let went = 0;
    const root = await mount(chatClient(), { onBack: () => (went += 1) });
    await press(byName(root, "Back"));
    expect(went).toBe(1);
  });
});

/** Replaces the mounted tree, for a second arrangement in one test. */
async function mountAgain(
  client: FakeChatClient,
  props: Partial<KithwireChannelProps>,
  provider: Partial<KithwireChatProviderProps> = {},
) {
  act(() => renderer?.unmount());
  return mount(client, props, provider);
}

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
    return <span data-testid="poll">{`poll ${messageId}`}</span>;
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
    expect(text(root, "poll")).toEqual(["poll 1", "poll 2"]);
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
        cardRenderers: {
          poll: () => <span data-testid="poll">channel poll</span>,
        },
      },
      {
        cardRenderers: {
          poll: Poll,
          invoice: () => <span data-testid="invoice">provider invoice</span>,
        },
      },
    );
    expect(text(root, "poll")).toEqual(["channel poll"]);
    expect(text(root, "invoice")).toEqual(["provider invoice"]);
  });
});
