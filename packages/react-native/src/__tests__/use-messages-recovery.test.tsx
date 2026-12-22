import React, { act } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { create, type ReactTestRenderer } from "react-test-renderer";
import type {
  CardActionEvent,
  ConnectionState,
  Message,
  MessageUpdate,
  StreamEnd,
  StreamUpdate,
} from "@kithwire/chat-core";
import { getCardActions, normalizeMessage } from "@kithwire/chat-core";
import { deferred, FakeChatClient } from "@kithwire/chat-core/testing";
import { ChatProvider } from "../providers/ChatProvider";
import { useMessages } from "../hooks/useMessages";

function message(id: number, overrides: Partial<Message> = {}): Message {
  return {
    ...normalizeMessage({
      id,
      channel_id: "ch1",
      sender_id: "u1",
      type: "text",
      content: `message ${id}`,
      client_msg_id: `client-${id}`,
      created_at: "2026-10-03T00:00:00Z",
      updated_at: "2026-10-03T00:00:00Z",
    }),
    ...overrides,
  };
}

const action: CardActionEvent = {
  channelId: "ch1",
  messageId: 22,
  action: "accept",
  data: {},
  userId: "u2",
  at: "2026-10-03T00:01:00Z",
};

type Page = { messages: Message[]; hasMore: boolean };

// FakeChatClient names the first send's optimistic message local-1; a resend
// keeps its id.
const LOCAL_ID = "local-1";

// A connected client with `history`. The latest send waits for `acknowledge`
// or `rejectSend`, and `holdNextPage` keeps the next history request open.
function fixture(history: Message[], hasMore = false) {
  const client = new FakeChatClient("u1");
  client.connectionState = "connected";
  const answerHistory = async (): Promise<Page> => ({
    messages: history,
    hasMore,
  });
  client.answerGetMessages = answerHistory;
  let send = deferred<Message>();
  client.answerSend = () => {
    send = deferred<Message>();
    return send.promise;
  };
  const answerNextPage = (reply: Promise<Page>) => {
    client.answerGetMessages = () => {
      client.answerGetMessages = answerHistory;
      return reply;
    };
  };
  return {
    client,
    acknowledge: (sent: Message) => send.resolve(sent),
    rejectSend: (error: Error) => send.reject(error),
    // Keeps the next history request open; returns what answers it.
    holdNextPage: () => {
      const page = deferred<Page>();
      answerNextPage(page.promise);
      return page.resolve;
    },
    answerNextPage: (page: Page) => answerNextPage(Promise.resolve(page)),
    historyRequests: () =>
      client.sent.flatMap((sent) =>
        sent.type === "get.messages"
          ? [{ channelId: sent.channelId, params: sent.params }]
          : [],
      ),
    stream: (update: StreamUpdate) => client.emit("streamUpdated", update),
    expire: (stream: Omit<StreamEnd, "status">) =>
      client.emit("streamExpired", stream),
    state: (value: ConnectionState) => client.emit("connectionState", value),
    add: (value: Message) => client.emit("message", value),
    update: (value: MessageUpdate) => client.emit("messageUpdated", value),
    delete: (id: number) => client.emit("messageDeleted", "ch1", id),
    card: () => client.emit("cardActioned", action),
    refresh: (
      messages: Message[],
      protectedIds: number[] = [],
      more = false,
      channelId = "ch1",
    ) =>
      client.emit("messagesRefreshed", {
        channelId,
        messages,
        protectedIds,
        hasMore: more,
        deletedIds: [],
        updates: [],
        cardActions: [],
      }),
  };
}

const renderers: ReactTestRenderer[] = [];
beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(() => {
  vi.unstubAllGlobals();
});
afterEach(async () => {
  await act(async () => {
    renderers.splice(0).forEach((renderer) => renderer.unmount());
  });
});

async function mount(client: FakeChatClient) {
  let current!: ReturnType<typeof useMessages>;
  function Probe() {
    current = useMessages("ch1");
    return null;
  }
  await act(async () => {
    renderers.push(
      create(
        <ChatProvider client={client} userId="u1">
          <Probe />
        </ChatProvider>,
      ),
    );
    await Promise.resolve();
  });
  return () => current;
}

describe("useMessages consumes silent authorization recovery", () => {
  it("removes only the expired sender's stream placeholder and preserves pending sends and confirmed messages", async () => {
    const f = fixture([message(20)]);
    const current = await mount(f.client);
    const stream: StreamUpdate = {
      channelId: "ch1",
      streamId: "expiring",
      senderId: "u2",
      kind: "text",
      text: "working",
    };
    await act(async () => {
      current().sendMessage({ content: "queued" });
      f.stream(stream);
      f.stream({ ...stream, streamId: "staying", senderId: "u3" });
    });
    expect(current().messages.map((msg) => msg.clientMsgId)).toEqual([
      "client-20",
      LOCAL_ID,
      "expiring",
      "staying",
    ]);
    await act(async () => {
      f.expire({ ...stream, channelId: "ch2" });
      f.expire({ ...stream, senderId: "u3" });
    });
    expect(current().messages).toHaveLength(4);
    await act(async () => {
      f.expire(stream);
    });
    expect(current().messages.map((msg) => msg.clientMsgId)).toEqual([
      "client-20",
      LOCAL_ID,
      "staying",
    ]);
    await act(async () => {
      f.add(message(24, { clientMsgId: stream.streamId }));
      f.expire(stream);
    });
    expect(
      current().messages.find((msg) => msg.clientMsgId === stream.streamId),
    ).toMatchObject({ id: 24, sendingStatus: "sent" });
    expect(
      current().messages.find((msg) => msg.clientMsgId === LOCAL_ID)
        ?.sendingStatus,
    ).toBe("pending");
    await act(async () => {
      renderers.pop()!.unmount();
    });
    expect(f.client.subscribers("streamExpired")).toBe(0);
  });

  it("removes a deleted latest-window row, retains older history, and adopts offline card answers", async () => {
    const card = message(22, { type: "custom", customType: "action_card" });
    const f = fixture([message(1), message(20), message(21), card]);
    const current = await mount(f.client);
    const answered = {
      ...card,
      metadata: {
        _actions: [
          { user_id: "u2", action: "accept", data: {}, at: action.at },
        ],
      },
    };
    await act(async () => {
      f.refresh([message(20), answered], [], true);
    });
    expect(current().messages.map((msg) => msg.id)).toEqual([1, 20, 22]);
    expect(getCardActions(current().messages[2]!)).toEqual([
      { userId: "u2", action: "accept", data: {}, at: action.at },
    ]);
  });

  it("preserves pending sends and live edits, deletes, card answers and newly arrived rows", async () => {
    const card = message(22, { type: "custom", customType: "action_card" });
    const f = fixture([message(20), message(21), card]);
    const current = await mount(f.client);
    await act(async () => {
      current().sendMessage({ content: "queued" });
      f.update({
        ...message(20),
        content: "live edit",
        metadata: { revision: 2 },
      });
      f.delete(21);
      f.card();
      f.add(message(23, { content: "live new" }));
      f.refresh(
        [message(20), message(21), card, message(23)],
        [20, 21, 22, 23],
      );
    });
    expect(current().messages.map((msg) => msg.id)).toEqual([20, 22, 23, 0]);
    expect(current().messages[0]).toMatchObject({
      content: "live edit",
      metadata: { revision: 2 },
    });
    expect(getCardActions(current().messages[1]!)).toHaveLength(1);
    expect(current().messages[2]?.content).toBe("live new");
    expect(current().messages[3]).toMatchObject({
      clientMsgId: LOCAL_ID,
      sendingStatus: "pending",
    });
  });

  it("replaces a snapshot-confirmed pending send once and tolerates its later acknowledgement", async () => {
    const f = fixture([]);
    const current = await mount(f.client);
    const sent = message(30, { clientMsgId: LOCAL_ID });
    await act(async () => {
      current().sendMessage({ content: "queued" });
      f.refresh([sent]);
    });
    expect(current().messages).toEqual([sent]);
    await act(async () => {
      f.acknowledge(sent);
      await Promise.resolve();
    });
    expect(current().messages).toHaveLength(1);
    expect(current().messages[0]).toMatchObject({
      id: 30,
      sendingStatus: "sent",
    });
  });

  it("ignores another channel's refresh and releases the subscription on unmount", async () => {
    const initial = message(20);
    const f = fixture([initial]);
    const current = await mount(f.client);
    await act(async () => {
      f.refresh([], [], false, "ch2");
    });
    expect(current().messages).toEqual([initial]);
    await act(async () => {
      renderers.pop()!.unmount();
    });
    expect(f.client.subscribers("messagesRefreshed")).toBe(0);
  });

  it("does not let a delayed generic reconnect fetch undo recovered live changes", async () => {
    const card = message(22, { type: "custom", customType: "action_card" });
    const initial = [message(20), message(21), card];
    const f = fixture(initial);
    const current = await mount(f.client);
    const finish = f.holdNextPage();
    await act(async () => {
      f.state("reconnecting");
      f.state("connected");
    });
    expect(f.historyRequests()).toHaveLength(2);
    await act(async () => {
      f.update({
        ...message(20),
        content: "live edit",
        metadata: { revision: 2 },
      });
      f.delete(21);
      f.card();
      f.refresh(initial, [20, 21, 22]);
    });
    expect(current().messages.map((msg) => msg.id)).toEqual([20, 22]);
    await act(async () => {
      finish({ messages: initial, hasMore: false });
      await Promise.resolve();
    });
    expect.soft(current().messages.map((msg) => msg.id)).toEqual([20, 22]);
    expect.soft(current().messages[0]?.content).toBe("live edit");
    expect
      .soft(getCardActions(current().messages.find((msg) => msg.id === 22)!))
      .toHaveLength(1);
  });

  it("allows paging the newly accessible older history advertised by a recovery snapshot", async () => {
    const f = fixture([]);
    const current = await mount(f.client);
    await act(async () => {
      f.refresh([message(100), message(101)], [], true);
    });
    f.answerNextPage({ messages: [message(99)], hasMore: false });
    await act(async () => {
      await current().loadMore();
    });
    expect(current().messages.map((msg) => msg.id)).toEqual([99, 100, 101]);
    expect(f.historyRequests().at(-1)).toEqual({
      channelId: "ch1",
      params: { before: 100, limit: 50 },
    });
  });

  it("preserves live mutations and a newly acknowledged send during the generic reconnect fetch", async () => {
    const card = message(22, { type: "custom", customType: "action_card" });
    const initial = [message(20), message(21), card];
    const f = fixture(initial);
    const current = await mount(f.client);
    const finish = f.holdNextPage();
    await act(async () => {
      f.state("reconnecting");
      f.state("connected");
      current().sendMessage({ content: "queued" });
      f.acknowledge(message(23, { clientMsgId: LOCAL_ID }));
      f.update({
        ...message(20),
        content: "live edit",
        metadata: { revision: 2 },
      });
      f.delete(21);
      f.card();
      await Promise.resolve();
    });
    expect(current().messages.map((msg) => msg.id)).toEqual([20, 22, 23]);
    await act(async () => {
      finish({ messages: initial, hasMore: false });
      await Promise.resolve();
    });
    expect.soft(current().messages.map((msg) => msg.id)).toEqual([20, 22, 23]);
    expect.soft(current().messages[0]?.content).toBe("live edit");
    expect
      .soft(getCardActions(current().messages.find((msg) => msg.id === 22)!))
      .toHaveLength(1);
  });

  it("does not let the initial page arriving late undo a recovery snapshot", async () => {
    const initial = [message(20), message(21)];
    const f = fixture(initial);
    const finish = f.holdNextPage();
    const current = await mount(f.client);
    await act(async () => {
      f.refresh(
        [message(20, { content: "recovered edit" }), message(22)],
        [],
        false,
      );
    });
    expect(current().messages.map((msg) => msg.id)).toEqual([20, 22]);
    expect.soft(current().loading).toBe(false);
    await act(async () => {
      finish({ messages: initial, hasMore: false });
      await Promise.resolve();
    });
    expect.soft(current().messages.map((msg) => msg.id)).toEqual([20, 22]);
    expect.soft(current().messages[0]?.content).toBe("recovered edit");
    expect(current().loading).toBe(false);
  });

  it("materializes freshly accessible rows while preserving live edits and card answers received before their snapshot", async () => {
    const f = fixture([]);
    const current = await mount(f.client);
    const card = message(22, { type: "custom", customType: "action_card" });
    await act(async () => {
      f.update({
        ...message(20),
        content: "live edit",
        metadata: { revision: 2 },
      });
      f.card();
      f.refresh([message(20), card], [20, 22]);
    });
    expect.soft(current().messages.map((msg) => msg.id)).toEqual([20, 22]);
    expect
      .soft(current().messages.find((msg) => msg.id === 20)?.content)
      .toBe("live edit");
    const recoveredCard = current().messages.find((msg) => msg.id === 22);
    expect
      .soft(recoveredCard ? getCardActions(recoveredCard) : [])
      .toEqual([{ userId: "u2", action: "accept", data: {}, at: action.at }]);
  });

  it("ignores a generic reconnect response from a connection that has already been lost again", async () => {
    const initial = message(20);
    const f = fixture([initial]);
    const current = await mount(f.client);
    const finish = f.holdNextPage();
    await act(async () => {
      f.state("reconnecting");
      f.state("connected");
    });
    await act(async () => {
      f.state("reconnecting");
    });
    await act(async () => {
      finish({
        messages: [message(20, { content: "old connection snapshot" })],
        hasMore: false,
      });
      await Promise.resolve();
    });
    expect(current().messages).toEqual([initial]);
  });

  it("adopts offline card edits while retaining only card deltas from the current reconnect", async () => {
    const card = message(22, { type: "custom", customType: "action_card" });
    const f = fixture([card]);
    const current = await mount(f.client);
    await act(async () => {
      f.update({
        ...card,
        content: "before reconnect",
        metadata: { revision: 1 },
      });
    });
    const finish = f.holdNextPage();
    await act(async () => {
      f.state("reconnecting");
      f.state("connected");
      f.card();
    });
    const offline = {
      ...card,
      content: "newer offline edit",
      metadata: {
        revision: 2,
        _actions: [
          {
            user_id: "u3",
            action: "inspect",
            data: {},
            at: "2026-10-03T00:00:30Z",
          },
        ],
      },
    };
    await act(async () => {
      finish({ messages: [offline], hasMore: false });
      await Promise.resolve();
    });
    expect.soft(current().messages[0]?.content).toBe("newer offline edit");
    expect.soft(current().messages[0]?.metadata["revision"]).toBe(2);
    expect.soft(getCardActions(current().messages[0]!)).toEqual([
      { userId: "u3", action: "inspect", data: {}, at: "2026-10-03T00:00:30Z" },
      { userId: "u2", action: "accept", data: {}, at: action.at },
    ]);
  });

  it("preserves a successfully retried send acknowledged during the generic reconnect fetch", async () => {
    const f = fixture([message(20)]);
    const current = await mount(f.client);
    await act(async () => {
      current().sendMessage({ content: "queued" });
      f.rejectSend(new Error("offline"));
      await Promise.resolve();
    });
    expect(
      current().messages.find((msg) => msg.clientMsgId === LOCAL_ID)
        ?.sendingStatus,
    ).toBe("failed");
    const finish = f.holdNextPage();
    await act(async () => {
      f.state("reconnecting");
      f.state("connected");
    });
    await act(async () => {
      current().resend(LOCAL_ID);
      f.acknowledge(message(23, { clientMsgId: LOCAL_ID }));
      await Promise.resolve();
    });
    expect(current().messages.map((msg) => msg.id)).toEqual([20, 23]);
    await act(async () => {
      finish({ messages: [message(20)], hasMore: false });
      await Promise.resolve();
    });
    expect(current().messages.map((msg) => msg.id)).toEqual([20, 23]);
    expect(current().messages[1]?.sendingStatus).toBe("sent");
  });
});
