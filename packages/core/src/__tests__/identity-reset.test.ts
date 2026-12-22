import { describe, expect, it } from "vitest";
import { createAttachmentUrls } from "../attachments/attachment-urls";
import { trackChannel } from "../channel/channel-tracker";
import { AuthError } from "../client/auth-error";
import { RequestSupersededError } from "../client/errors";
import { ChatClientImpl } from "../client/chat-client-impl";
import { HttpResponseError } from "../client/http";
import { createChannelMessages } from "../collection/channel-messages";
import { createChannelStreams } from "../collection/channel-streams";
import type { Channel } from "../types/channel";
import { deferred, flush, makeMessage } from "../testing";
import { FetchStub } from "./support/fetch-stub";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const channelId = "12345678-1234-1234-1234-123456789abc";
const AT = "2026-10-03T00:00:05.000Z";
const row = (id: number, content: string) => ({
  id,
  channel_id: channelId,
  sender_id: "alice",
  type: "text",
  content,
  client_msg_id: `client-${id}`,
  created_at: "2026-10-03T00:00:00Z",
  updated_at: "2026-10-03T00:00:00Z",
});
const channelOf = (member: string) => ({
  id: channelId,
  type: "group",
  status: "active",
  participants: [{ user_id: member, role: "member" }],
});
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200 });
const forbidden = () =>
  new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });

/** A client whose REST answers depend on who is signed in, as a gateway's do. */
function fixture() {
  const transport = new StubTransport(true);
  const network = new FetchStub();
  const session = { user: "" };
  const client = new ChatClientImpl(
    transport,
    "http://gw",
    async () => `token-of-${session.user}`,
    memoryStorage().storage,
    {},
    { fetch: network.fetch },
  );
  const signIn = (userId: string) => {
    session.user = userId;
    return client.connect(userId);
  };
  const establish = async (connecting: Promise<void>) => {
    await flush();
    transport.emit({
      type: "connection.established",
      user_id: session.user,
      connected_at: "2026-10-03T00:00:00Z",
    });
    await connecting;
  };
  return { client, transport, network, signIn, establish };
}

/** Whose token a request carries. */
const userOf = (init: RequestInit | undefined) =>
  new Headers(init?.headers)
    .get("Authorization")
    ?.replace("Bearer token-of-", "");

/** The gateway: Alice is a member of the channel, nobody else is. */
function aliceOnly(network: FetchStub) {
  network.use(async (input, init) => {
    if (userOf(init) !== "alice") return forbidden();
    return String(input).includes("/messages")
      ? json({ messages: [row(1, "alice's history")], has_more: false })
      : json(channelOf("alice"));
  });
}

describe("one channel's messages across identities", () => {
  async function open() {
    const f = fixture();
    aliceOnly(f.network);
    await f.establish(f.signIn("alice"));
    const messages = createChannelMessages(f.client, channelId, () => AT);
    const stop = messages.subscribe(() => {});
    await flush();
    expect(messages.getSnapshot().messages.map((m) => m.content)).toEqual([
      "alice's history",
    ]);
    return { ...f, messages, stop, snapshot: () => messages.getSnapshot() };
  }

  it("drops the previous user's messages the moment another user connects", async () => {
    const c = await open();
    const switching = c.signIn("bob");
    expect(c.snapshot()).toMatchObject({ status: "loading", messages: [] });
    await c.establish(switching);
  });

  it("shows a user who may not read the channel an error, never the previous user's messages", async () => {
    const c = await open();
    const seen: string[][] = [];
    c.messages.subscribe(() =>
      seen.push(c.snapshot().messages.map((m) => m.content)),
    );
    await c.establish(c.signIn("bob"));
    await flush();
    expect(c.snapshot()).toMatchObject({ status: "error", messages: [] });
    expect(c.snapshot().error).toBeInstanceOf(HttpResponseError);
    expect(seen.flat()).toEqual([]);
  });

  it("loads the next user's own history", async () => {
    const c = await open();
    c.network.use(async () =>
      json({ messages: [row(2, "bob's history")], has_more: false }),
    );
    await c.establish(c.signIn("bob"));
    await flush();
    expect(c.snapshot()).toMatchObject({ status: "ready", error: null });
    expect(c.snapshot().messages.map((m) => m.content)).toEqual([
      "bob's history",
    ]);
  });

  it("ignores the previous user's page of older messages", async () => {
    const f = fixture();
    const older = deferred<Response>();
    f.network.use(async (input, init) => {
      if (String(input).includes("before=")) return older.promise;
      const user = userOf(init);
      return json({
        messages: [row(user === "alice" ? 5 : 9, `${user}'s history`)],
        has_more: true,
      });
    });
    await f.establish(f.signIn("alice"));
    const messages = createChannelMessages(f.client, channelId, () => AT);
    messages.subscribe(() => {});
    await flush();
    const loading = messages.loadMore();
    await flush();
    await f.establish(f.signIn("bob"));
    await flush();
    older.resolve(
      json({ messages: [row(4, "alice, older")], has_more: false }),
    );
    await loading;
    await flush();
    expect(messages.getSnapshot()).toMatchObject({
      status: "ready",
      error: null,
      loadingMore: false,
    });
    expect(messages.getSnapshot().messages.map((m) => m.content)).toEqual([
      "bob's history",
    ]);
  });

  it("drops the messages when the session is refused for good", async () => {
    const c = await open();
    c.network.use(async () => new Response("{}", { status: 401 }));
    await c.client.getReadReceipts(channelId).catch(() => {});
    expect(c.client.connectionState).toBe("unauthorized");
    expect(c.snapshot()).toMatchObject({ status: "error", messages: [] });
    expect(c.snapshot().error).toBeInstanceOf(AuthError);
  });

  it("drops a pending send of the previous user instead of showing it as the next user's", async () => {
    const c = await open();
    c.messages.send({ content: "alice's unsent note" });
    await c.establish(c.signIn("bob"));
    await flush();
    expect(c.snapshot().messages).toEqual([]);
  });
});

describe("one channel's Streams across identities", () => {
  it("drops the previous user's placeholders and forgets which Streams finished", async () => {
    const f = fixture();
    aliceOnly(f.network);
    await f.establish(f.signIn("alice"));
    const streams = createChannelStreams(f.client, channelId, () => AT);
    streams.subscribe(() => {});
    const stream = {
      type: "stream.updated" as const,
      channel_id: channelId,
      stream_id: "s1",
      sender_id: "agent",
      kind: "text" as const,
      text: "working",
    };
    f.transport.emit(stream);
    f.transport.emit({
      type: "message.new",
      id: 3,
      channel_id: channelId,
      sender_id: "agent",
      msg_type: "text",
      content: "done",
      metadata: {},
      client_msg_id: "s1",
      created_at: "2026-10-03T00:00:00Z",
    });
    f.transport.emit({ ...stream, stream_id: "s2" });
    expect(streams.getSnapshot().map((m) => m.clientMsgId)).toEqual(["s2"]);

    await f.establish(f.signIn("bob"));
    expect(streams.getSnapshot()).toEqual([]);
    f.transport.emit(stream);
    expect(streams.getSnapshot().map((m) => m.clientMsgId)).toEqual(["s1"]);
    f.client.disconnect();
  });
});

describe("a tracked channel across identities", () => {
  function track(f: ReturnType<typeof fixture>, userId: string) {
    const events: Array<Channel | Error | "reset"> = [];
    const stop = trackChannel(f.client, channelId, userId, {
      onChannel: (channel) => events.push(channel),
      onError: (error) => events.push(error),
      onReset: () => events.push("reset"),
    });
    return { events, stop };
  }

  it("drops the previous user's channel and reports the next user's refusal", async () => {
    const f = fixture();
    aliceOnly(f.network);
    await f.establish(f.signIn("alice"));
    const { events } = track(f, "alice");
    await flush();
    expect(events).toMatchObject([{ participants: [{ userId: "alice" }] }]);

    await f.establish(f.signIn("bob"));
    await flush();
    expect(events.slice(1)).toEqual(["reset", expect.any(HttpResponseError)]);
  });

  it("does not publish the previous user's channel when it arrives after the switch", async () => {
    const f = fixture();
    const held = deferred<Response>();
    f.network.use(() => held.promise);
    await f.establish(f.signIn("alice"));
    const { events } = track(f, "alice");
    await flush();
    f.network.use(async () => json(channelOf("bob")));
    await f.establish(f.signIn("bob"));
    held.resolve(json(channelOf("alice")));
    await flush();
    expect(events).toMatchObject([
      "reset",
      { participants: [{ userId: "bob" }] },
    ]);
  });

  it("drops the channel when the session is refused for good", async () => {
    const f = fixture();
    aliceOnly(f.network);
    await f.establish(f.signIn("alice"));
    const { events } = track(f, "alice");
    await flush();
    f.network.use(async () => new Response("{}", { status: 401 }));
    await f.client.getReadReceipts(channelId).catch(() => {});
    expect(events.slice(1)).toEqual(["reset", expect.any(AuthError)]);
  });
});

describe("re-signed attachment URLs across identities", () => {
  it("does not hand the next user a message re-signed for the previous one", async () => {
    const f = fixture();
    const signed = (user: string) => ({
      ...row(1, "scan"),
      attachments: [
        {
          storage_key: "key",
          file_name: "scan.pdf",
          mime_type: "application/pdf",
          file_size: 7,
          url: `https://storage.example/scan.pdf?signed-for=${user}`,
        },
      ],
    });
    f.network.use(async (_input, init) =>
      json({ messages: [signed(String(userOf(init)))], has_more: false }),
    );
    await f.establish(f.signIn("alice"));
    const urls = createAttachmentUrls({ client: f.client, now: () => 0 });
    const message = (await f.client.getMessages(channelId, { limit: 1 }))
      .messages[0]!;
    const forAlice = await urls.refresh(message);
    expect(forAlice?.attachments?.[0]?.url).toContain("signed-for=alice");

    await f.establish(f.signIn("bob"));
    const forBob = await urls.refresh(message);
    expect(forBob?.attachments?.[0]?.url).toContain("signed-for=bob");
  });
});

describe("a controller nobody was subscribed to when the identity ended", () => {
  async function loadedByAlice() {
    const f = fixture();
    aliceOnly(f.network);
    await f.establish(f.signIn("alice"));
    const messages = createChannelMessages(f.client, channelId, () => AT);
    const stop = messages.subscribe(() => {});
    await flush();
    return { ...f, messages, stop };
  }

  it("shows a reader none of the previous user's messages", async () => {
    const c = await loadedByAlice();
    c.stop();
    expect(c.messages.getSnapshot().messages).toHaveLength(1);
    const switching = c.signIn("bob");
    expect(c.messages.getSnapshot()).toMatchObject({
      status: "loading",
      messages: [],
    });
    await c.establish(switching);
  });

  it("shows a reader the refusal, not the messages, once the session is refused", async () => {
    const c = await loadedByAlice();
    c.stop();
    c.transport.change("unauthorized");
    expect(c.messages.getSnapshot()).toMatchObject({
      status: "error",
      messages: [],
    });
    expect(c.messages.getSnapshot().error).toBeInstanceOf(AuthError);
  });

  it("does not send the previous user's failed message again as the next user", async () => {
    const c = await loadedByAlice();
    c.messages.send({ content: "alice's failed note" });
    const frame = c.transport.sent("message.send")[0]!;
    c.transport.emit({
      type: "error",
      ref: frame.ref,
      code: 4003,
      message: "Not a participant",
    });
    await flush();
    expect(c.messages.getSnapshot().messages.at(-1)).toMatchObject({
      sendingStatus: "failed",
    });
    c.stop();
    await c.establish(c.signIn("bob"));

    c.messages.resend(frame.client_msg_id);
    expect(c.transport.sent("message.send")).toHaveLength(1);
    expect(c.messages.getSnapshot().messages).toEqual([]);
  });

  it("shows a reader none of the previous user's Streams", async () => {
    const f = fixture();
    aliceOnly(f.network);
    await f.establish(f.signIn("alice"));
    const streams = createChannelStreams(f.client, channelId, () => AT);
    const stop = streams.subscribe(() => {});
    f.transport.emit({
      type: "stream.updated",
      channel_id: channelId,
      stream_id: "s1",
      sender_id: "agent",
      kind: "text",
      text: "for alice",
    });
    expect(streams.getSnapshot()).toHaveLength(1);
    stop();
    await f.establish(f.signIn("bob"));
    expect(streams.getSnapshot()).toEqual([]);
  });
});

describe("a re-signing request the previous identity started", () => {
  it("is not answered with the URL signed for that identity", async () => {
    const page = deferred<{
      messages: ReturnType<typeof makeMessage>[];
      hasMore: boolean;
    }>();
    const client = { identityEpoch: 0, getMessages: () => page.promise };
    const urls = createAttachmentUrls({ client, now: () => 0 });
    const message = makeMessage(1, { channelId });
    const refreshing = urls.refresh(message);
    client.identityEpoch = 1;
    page.resolve({
      messages: [{ ...message, content: "signed for the previous user" }],
      hasMore: false,
    });
    await expect(refreshing).rejects.toBeInstanceOf(RequestSupersededError);
  });
});

describe("a tracked channel and the user who is signed in", () => {
  const withUnread = (member: string) => ({
    ...channelOf(member),
    unread_count: 0,
  });
  const newMessage = (senderId: string) => ({
    type: "message.new" as const,
    id: 7,
    channel_id: channelId,
    sender_id: senderId,
    msg_type: "text" as const,
    content: "hello",
    metadata: {},
    client_msg_id: "client-7",
    created_at: "2026-10-03T00:00:00Z",
  });
  function track(f: ReturnType<typeof fixture>, userId: string) {
    const events: Array<Channel | Error | "reset"> = [];
    trackChannel(f.client, channelId, userId, {
      onChannel: (channel) => events.push(channel),
      onError: (error) => events.push(error),
      onReset: () => events.push("reset"),
    });
    return events;
  }

  it("loads the channel again when the refused user signs in again", async () => {
    const f = fixture();
    aliceOnly(f.network);
    await f.establish(f.signIn("alice"));
    const events = track(f, "alice");
    await flush();
    f.transport.change("unauthorized");
    expect(events.slice(1)).toEqual(["reset", expect.any(AuthError)]);

    await f.establish(f.signIn("alice"));
    await flush();
    expect(events.slice(3)).toMatchObject([
      "reset",
      { participants: [{ userId: "alice" }] },
    ]);
  });

  it("counts unread messages for the user who connected since, not the one it was started for", async () => {
    const f = fixture();
    f.network.use(async (_input, init) =>
      json(withUnread(String(userOf(init)))),
    );
    await f.establish(f.signIn("alice"));
    const events = track(f, "alice");
    await flush();
    await f.establish(f.signIn("bob"));
    await flush();

    f.transport.emit(newMessage("bob"));
    expect(events.at(-1)).toMatchObject({
      lastMessage: { id: 7 },
      unreadCount: 0,
    });
    f.transport.emit({ ...newMessage("alice"), id: 8, client_msg_id: "c8" });
    expect(events.at(-1)).toMatchObject({ unreadCount: 1 });
  });
});
