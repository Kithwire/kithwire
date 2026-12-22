import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { KithwireChatProvider as ChatProvider } from "../providers/KithwireChatProvider";
import { useMessageSearch } from "../hooks/useMessageSearch";
import { useReadReceipts } from "../hooks/useReadReceipts";
import { useTypingIndicator } from "../hooks/useTypingIndicator";
import { deferred, FakeChatClient } from "@kithwire/chat-core/testing";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

let hooks: {
  receipts: ReturnType<typeof useReadReceipts>;
  typing: ReturnType<typeof useTypingIndicator>;
  search: ReturnType<typeof useMessageSearch>;
};

function Probe({ channelId }: { channelId: string }) {
  hooks = {
    receipts: useReadReceipts(channelId),
    typing: useTypingIndicator(channelId),
    search: useMessageSearch(channelId),
  };
  return null;
}

async function mount(client: FakeChatClient, channelId: string) {
  const view = (id: string) => (
    <ChatProvider client={client} userId="u1">
      <Probe channelId={id} />
    </ChatProvider>
  );
  await act(async () => {
    renderer = create(view(channelId));
  });
  return (next: string) =>
    act(async () => {
      renderer?.update(view(next));
    });
}

function found(content: string): Message {
  return {
    id: 1,
    channelId: "a",
    senderId: "u2",
    type: "text",
    content,
    metadata: {},
    clientMsgId: content,
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
  };
}

describe("channel-scoped hooks", () => {
  it("start each channel's read receipts empty", async () => {
    const client = new FakeChatClient();
    client.answerReadReceipts = async (channelId) =>
      channelId === "a" ? [{ userId: "u2", lastReadMsgId: 10 }] : [];
    const switchTo = await mount(client, "a");
    expect(hooks.receipts.receipts.get("u2")).toBe(10);
    await switchTo("b");
    expect([...hooks.receipts.receipts]).toEqual([]);
  });

  it("report receipts that failed to load", async () => {
    const client = new FakeChatClient();
    client.answerReadReceipts = () => Promise.reject(new Error("offline"));
    await mount(client, "a");
    expect(hooks.receipts.error?.message).toBe("offline");
  });

  it("forget who was typing in the previous channel", async () => {
    const client = new FakeChatClient();
    const switchTo = await mount(client, "a");
    await act(async () => client.emit("typing", "a", "u2", true));
    expect(hooks.typing.typingUserIds).toEqual(["u2"]);
    await switchTo("b");
    expect(hooks.typing.typingUserIds).toEqual([]);
  });

  it("signal typing at once in a newly opened channel", async () => {
    const client = new FakeChatClient();
    const switchTo = await mount(client, "a");
    act(() => hooks.typing.startTyping());
    await switchTo("b");
    act(() => hooks.typing.startTyping());
    expect(client.sent.filter((sent) => sent.type === "typing.start")).toEqual([
      { type: "typing.start", channelId: "a" },
      { type: "typing.start", channelId: "b" },
    ]);
  });

  it("keep the latest search's results when an earlier one answers last", async () => {
    const client = new FakeChatClient();
    const slow = deferred<Message[]>();
    client.answerSearch = (_channelId, query) =>
      query === "first" ? slow.promise : Promise.resolve([found("second")]);
    await mount(client, "a");
    let first!: Promise<void>;
    await act(async () => {
      first = hooks.search.search("first");
      await hooks.search.search("second");
    });
    await act(async () => {
      slow.resolve([found("first")]);
      await first;
    });
    expect(hooks.search.results.map((m) => m.content)).toEqual(["second"]);
    expect(hooks.search.loading).toBe(false);
  });
});
