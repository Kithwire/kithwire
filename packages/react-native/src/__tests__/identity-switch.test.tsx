import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthError,
  ChatClientImpl,
  type Channel,
  type ChatClient,
  type IdentityReset,
  MemoryCacheAdapter,
  type Message,
} from "@kithwire/chat-core";
import {
  deferred,
  FakeChatClient,
  flush,
  makeMessage,
  StubTransport,
} from "@kithwire/chat-core/testing";
import { useChannel } from "../hooks/useChannel";
import { useMessageSearch } from "../hooks/useMessageSearch";
import { useMessages } from "../hooks/useMessages";
import { usePresence } from "../hooks/usePresence";
import { useKithwireChat } from "../hooks/useKithwireChat";
import { useReadReceipts } from "../hooks/useReadReceipts";
import { useStreams } from "../hooks/useStreams";
import { useTypingIndicator } from "../hooks/useTypingIndicator";
import { useUpload } from "../hooks/useUpload";
import {
  ChatProvider,
  useKithwireChatContext,
} from "../providers/ChatProvider";

const CHANNEL = "ch1";

function channelFor(userId: string): Channel {
  return {
    id: CHANNEL,
    type: "group",
    status: "active",
    participants: [],
    metadata: { title: `${userId}'s view` },
    createdAt: "2026-10-03T00:00:00Z",
    updatedAt: "2026-10-03T00:00:00Z",
    unreadCount: 0,
    myCapabilities: ["channel.read"],
  };
}

/** What one render showed, and to whom. */
interface Shown {
  user: string;
  messages: string[];
  streams: string[];
  typing: string[];
  receipts: Array<[string, number]>;
  channel: unknown;
  presence: string[];
  search: string[];
  uploading: boolean;
}

const NOTHING = {
  messages: [],
  streams: [],
  typing: [],
  receipts: [],
  channel: undefined,
  presence: [],
  search: [],
  uploading: false,
};

interface Hooks {
  context: ReturnType<typeof useKithwireChatContext>;
  messages: ReturnType<typeof useMessages>;
  channel: ReturnType<typeof useChannel>;
  receipts: ReturnType<typeof useReadReceipts>;
  search: ReturnType<typeof useMessageSearch>;
  upload: ReturnType<typeof useUpload>;
}

let renders: Shown[];
let hooks: Hooks;

function Probe() {
  const user = useKithwireChat().currentUser;
  const context = useKithwireChatContext();
  const messages = useMessages(CHANNEL);
  const streams = useStreams(CHANNEL);
  const typing = useTypingIndicator(CHANNEL);
  const receipts = useReadReceipts(CHANNEL);
  const channel = useChannel(CHANNEL);
  const presence = usePresence();
  const search = useMessageSearch(CHANNEL);
  const upload = useUpload(CHANNEL);
  hooks = { context, messages, channel, receipts, search, upload };
  renders.push({
    user,
    messages: messages.messages.map((message) => message.content),
    streams: streams.map((stream) => stream.content),
    typing: typing.typingUserIds,
    receipts: [...receipts.receipts],
    channel: channel.channel?.metadata["title"],
    presence: [...presence.keys()],
    search: search.results.map((message) => message.content),
    uploading: upload.uploading,
  });
  return null;
}

let renderer: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  renders = [];
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

const settle = (run: () => void = () => {}) =>
  act(async () => {
    run();
    await flush();
  });

/**
 * Alice signed in with a channel full of her own state. `answers` decides
 * what the gateway tells whoever asks next.
 */
async function aliceSignedIn() {
  const client = new FakeChatClient();
  const answers = {
    messages: (): Promise<{ messages: Message[]; hasMore: boolean }> =>
      Promise.resolve({
        messages: [makeMessage(5, { content: "for alice" })],
        hasMore: false,
      }),
    channel: (): Promise<Channel> => Promise.resolve(channelFor("alice")),
    receipts: (): Promise<Array<{ userId: string; lastReadMsgId: number }>> =>
      Promise.resolve([{ userId: "carol", lastReadMsgId: 5 }]),
    search: (): Promise<Message[]> =>
      Promise.resolve([makeMessage(4, { content: "found for alice" })]),
  };
  client.answerGetMessages = () => answers.messages();
  client.answerGetChannel = () => answers.channel();
  client.answerReadReceipts = () => answers.receipts();
  client.answerSearch = () => answers.search();
  const tree = (userId: string, shown: ChatClient = client, probe = true) => (
    <ChatProvider client={shown} userId={userId}>
      {probe ? <Probe /> : null}
    </ChatProvider>
  );
  await act(async () => {
    renderer = create(tree("alice"));
    await flush();
  });
  await settle(() => {
    client.emit("streamUpdated", {
      channelId: CHANNEL,
      streamId: "stream-1",
      kind: "text",
      text: "streamed to alice",
      senderId: "agent",
    });
    client.emit("typing", CHANNEL, "carol", true);
    client.emit("presence", "carol", "online");
  });
  await settle(() => void hooks.search.search("anything"));
  expect(renders.at(-1)).toEqual({
    user: "alice",
    // The timeline carries the live Stream placeholder after the messages.
    messages: ["for alice", "streamed to alice"],
    streams: ["streamed to alice"],
    typing: ["carol"],
    receipts: [["carol", 5]],
    channel: "alice's view",
    presence: ["carol"],
    search: ["found for alice"],
    uploading: false,
  });
  return {
    client,
    answers,
    /**
     * The host app hands the mounted provider another user; with
     * `keepScreen: false` the screen that used the hooks goes away with it.
     */
    signIn: async (userId: string, { keepScreen = true } = {}) => {
      renders = [];
      await act(async () => {
        renderer!.update(tree(userId, client, keepScreen));
        await flush();
      });
    },
    /** The host app hands the mounted provider another client of the same user id. */
    replaceClient: async (next: ChatClient) => {
      renders = [];
      await act(async () => {
        renderer!.update(tree("alice", next));
        await flush();
      });
    },
  };
}

/** The upload of one file, whose storage PUT the test holds. */
function uploads(client: FakeChatClient) {
  client.answerUploadUrl = async () => ({
    uploadUrl: "https://storage.example/put",
    storageKey: "k",
    expiresAt: "",
  });
  client.answerFileMessage = async () => makeMessage(7);
  return {
    posted: () => client.sent.filter((sent) => sent.type === "file.send"),
    presigned: () =>
      client.sent.filter((sent) => sent.type === "upload.request"),
  };
}

const never = <T,>() => new Promise<T>(() => {});
const refused = () => Promise.reject(new Error("403 Forbidden"));

describe("a mounted provider handed another user", () => {
  it("never renders anything of the previous user's channel for the next user", async () => {
    const app = await aliceSignedIn();
    app.answers.messages = never;
    app.answers.channel = never;
    app.answers.receipts = never;
    await app.signIn("bob");

    expect(renders.length).toBeGreaterThan(0);
    for (const shown of renders)
      expect(shown).toEqual({ user: "bob", ...NOTHING });
    expect(hooks.messages.loading).toBe(true);
    expect(hooks.channel.loading).toBe(true);
  });

  it("shows a user who may not read the channel errors, never the previous user's data", async () => {
    const app = await aliceSignedIn();
    app.answers.messages = refused;
    app.answers.channel = refused;
    app.answers.receipts = refused;
    await app.signIn("bob");

    for (const shown of renders)
      expect(shown).toEqual({ user: "bob", ...NOTHING });
    expect(hooks.messages).toMatchObject({ status: "error", messages: [] });
    expect(hooks.messages.error?.message).toBe("403 Forbidden");
    expect(hooks.channel.error?.message).toBe("403 Forbidden");
    expect(hooks.receipts.error?.message).toBe("403 Forbidden");
  });

  it("loads the channel again as the next user", async () => {
    const app = await aliceSignedIn();
    app.answers.messages = () =>
      Promise.resolve({
        messages: [makeMessage(9, { content: "for bob" })],
        hasMore: false,
      });
    app.answers.channel = () => Promise.resolve(channelFor("bob"));
    app.answers.receipts = () =>
      Promise.resolve([{ userId: "dave", lastReadMsgId: 9 }]);
    await app.signIn("bob");

    expect(renders.at(-1)).toEqual({
      user: "bob",
      ...NOTHING,
      messages: ["for bob"],
      receipts: [["dave", 9]],
      channel: "bob's view",
    });
  });

  it("ignores what the gateway answers the previous user after the switch", async () => {
    const app = await aliceSignedIn();
    const slow = {
      channel: deferred<Channel>(),
      search: deferred<Message[]>(),
    };
    // Alice's search and channel reload are in flight when Bob is signed in.
    app.answers.search = () => slow.search.promise;
    app.answers.channel = () => slow.channel.promise;
    let searching!: Promise<void>;
    await settle(() => {
      searching = hooks.search.search("slow");
      app.client.emit("read", CHANNEL, "alice", 5);
    });
    app.answers.messages = never;
    app.answers.channel = never;
    app.answers.receipts = never;
    await app.signIn("bob");

    await settle(() => {
      slow.search.resolve([makeMessage(3, { content: "late for alice" })]);
      slow.channel.resolve(channelFor("alice again"));
    });
    await act(async () => searching);

    for (const shown of renders)
      expect(shown).toEqual({ user: "bob", ...NOTHING });
    expect(hooks.search.loading).toBe(false);
  });

  it("does not post as the next user a file the previous user was uploading", async () => {
    const app = await aliceSignedIn();
    const stored = deferred<{ ok: boolean }>();
    vi.stubGlobal("fetch", async (url: string) =>
      url.startsWith("file:")
        ? { blob: async () => ({ size: 1 }) }
        : stored.promise,
    );
    app.client.answerUploadUrl = async () => ({
      uploadUrl: "https://storage.example/put",
      storageKey: "k",
      expiresAt: "",
    });
    app.client.answerFileMessage = async () => makeMessage(7);
    let uploaded!: Promise<Message | null>;
    await settle(() => {
      uploaded = hooks.upload.uploadAndSend({
        uri: "file:///alice.pdf",
        fileName: "alice.pdf",
        fileSize: 1,
      });
    });
    expect(hooks.upload.uploading).toBe(true);
    app.answers.messages = never;
    app.answers.channel = never;
    app.answers.receipts = never;
    await app.signIn("bob");
    await settle(() => stored.resolve({ ok: true }));

    expect(await uploaded).toBeNull();
    expect(app.client.sent.filter((sent) => sent.type === "file.send")).toEqual(
      [],
    );
    for (const shown of renders)
      expect(shown).toEqual({ user: "bob", ...NOTHING });
    expect(hooks.upload.error).toBeNull();
  });

  it("does not hand the next user an attachment URL signed for the previous one", async () => {
    const app = await aliceSignedIn();
    const file = (signedFor: string) =>
      makeMessage(5, {
        type: "file",
        attachments: [
          {
            id: 1,
            fileName: "a.pdf",
            mimeType: "application/pdf",
            fileSize: 1,
            storageKey: "k",
            url: `https://storage.example/a.pdf?for=${signedFor}`,
          },
        ],
      });
    app.answers.messages = async () => ({
      messages: [file("alice")],
      hasMore: false,
    });
    const urlOf = async () =>
      (await hooks.context.attachmentUrls.refresh(file("stale")))
        ?.attachments?.[0]?.url;
    expect(await urlOf()).toContain("for=alice");

    app.answers.messages = async () => ({
      messages: [file("bob")],
      hasMore: false,
    });
    expect(await urlOf()).toContain("for=alice");
    await app.signIn("bob");
    expect(await urlOf()).toContain("for=bob");
  });
});

describe("an upload that outlives what started it", () => {
  it("is not posted as the next user when its screen unmounted during the switch", async () => {
    const app = await aliceSignedIn();
    const stored = deferred<{ ok: boolean; status: number }>();
    vi.stubGlobal("fetch", async (url: string) =>
      url.startsWith("file:")
        ? { blob: async () => ({ size: 1 }) }
        : stored.promise,
    );
    const { posted } = uploads(app.client);
    let uploaded!: Promise<Message | null>;
    await settle(() => {
      uploaded = hooks.upload.uploadAndSend({
        uri: "file:///alice.pdf",
        fileName: "alice.pdf",
        fileSize: 1,
      });
    });
    await app.signIn("bob", { keepScreen: false });
    await settle(() => stored.resolve({ ok: true, status: 200 }));

    expect(await uploaded).toBeNull();
    expect(posted()).toEqual([]);
  });

  it("is not posted once the client ended the identity, before anything rendered again", async () => {
    const app = await aliceSignedIn();
    const stored = deferred<{ ok: boolean; status: number }>();
    vi.stubGlobal("fetch", async (url: string) =>
      url.startsWith("file:")
        ? { blob: async () => ({ size: 1 }) }
        : stored.promise,
    );
    const { posted } = uploads(app.client);
    let uploaded!: Promise<Message | null>;
    await settle(() => {
      uploaded = hooks.upload.uploadAndSend({
        uri: "file:///alice.pdf",
        fileName: "alice.pdf",
        fileSize: 1,
      });
    });
    app.answers.messages = never;
    app.answers.channel = never;
    app.answers.receipts = never;
    // The switch and the end of the PUT reach the hook before React renders.
    await act(async () => {
      app.client.emit("identityReset", "switched");
      stored.resolve({ ok: true, status: 200 });
      await uploaded;
    });

    expect(await uploaded).toBeNull();
    expect(posted()).toEqual([]);
  });

  it("asks for no upload URL once the identity ended while the file was being read", async () => {
    const app = await aliceSignedIn();
    const read = deferred<{ blob: () => Promise<{ size: number }> }>();
    vi.stubGlobal("fetch", () => read.promise);
    const { presigned } = uploads(app.client);
    let uploaded!: Promise<Message | null>;
    await settle(() => {
      uploaded = hooks.upload.uploadAndSend({
        uri: "file:///alice.pdf",
        fileName: "alice.pdf",
        fileSize: 1,
      });
    });
    app.answers.messages = never;
    app.answers.channel = never;
    app.answers.receipts = never;
    await app.signIn("bob");
    await settle(() => read.resolve({ blob: async () => ({ size: 1 }) }));

    expect(await uploaded).toBeNull();
    expect(presigned()).toEqual([]);
  });
});

describe("a mounted provider handed another client", () => {
  it("never renders what the previous client loaded, though both are new clients of one user id", async () => {
    const app = await aliceSignedIn();
    const next = new FakeChatClient();
    next.answerGetMessages = never;
    next.answerGetChannel = never;
    next.answerReadReceipts = never;
    expect(next.identityEpoch).toBe(app.client.identityEpoch);
    await app.replaceClient(next);

    expect(renders.length).toBeGreaterThan(0);
    for (const shown of renders)
      expect(shown).toEqual({ user: "alice", ...NOTHING });
  });
});

/**
 * The real client behind the provider, over a gateway that answers every
 * request, or refuses every one of them once `refuses` is set.
 */
async function realClientSignedIn() {
  const transport = new StubTransport(true);
  const gateway = { refuses: false, requests: [] as string[] };
  const answerTo = (url: string): unknown => {
    if (url.includes("/messages/search")) return { messages: [] };
    if (url.includes("/messages"))
      return {
        messages: [
          {
            id: 5,
            channel_id: CHANNEL,
            sender_id: "carol",
            type: "text",
            content: "for alice",
            client_msg_id: "client-5",
            created_at: "2026-10-03T00:00:00Z",
            updated_at: "2026-10-03T00:00:00Z",
          },
        ],
        has_more: false,
      };
    if (url.endsWith("/read"))
      return { receipts: [{ user_id: "carol", last_read_msg_id: 5 }] };
    return {
      id: CHANNEL,
      type: "group",
      status: "active",
      participants: [{ user_id: "alice", role: "member" }],
      metadata: { title: "alice's view" },
    };
  };
  const client = new ChatClientImpl(
    transport,
    "http://gw",
    async () => "token",
    new MemoryCacheAdapter(),
    {},
    {
      fetch: async (input) => {
        gateway.requests.push(String(input));
        return gateway.refuses
          ? new Response("{}", { status: 401 })
          : new Response(JSON.stringify(answerTo(String(input))), {
              status: 200,
            });
      },
    },
  );
  const resets: IdentityReset[] = [];
  client.onIdentityReset((reason) => resets.push(reason));
  const establish = () =>
    settle(() =>
      transport.emit({
        type: "connection.established",
        user_id: "alice",
        connected_at: "2026-10-03T00:00:00Z",
      }),
    );
  await act(async () => {
    renderer = create(
      <ChatProvider client={client} userId="alice">
        <Probe />
      </ChatProvider>,
    );
    await flush();
  });
  await establish();
  const loaded = {
    user: "alice",
    ...NOTHING,
    messages: ["for alice"],
    receipts: [["carol", 5]],
    channel: "alice's view",
  };
  expect(renders.at(-1)).toEqual(loaded);
  /** One refused request: the gateway then refuses its retry too. */
  const refuse = async () => {
    gateway.refuses = true;
    await settle(() => void hooks.search.search("anything").catch(() => {}));
    // Whatever the hooks ask in answer to the refusal gets its turns.
    for (let round = 0; round < 6; round += 1) await settle();
  };
  return { client, transport, gateway, resets, establish, loaded, refuse };
}

describe("the real client's session refused for good, under every hook", () => {
  it("asks the gateway nothing more and ends the identity once", async () => {
    const app = await realClientSignedIn();
    const asked = app.gateway.requests.length;
    await app.refuse();

    // The refused search and its one retry with a fresh token.
    expect(app.gateway.requests.length - asked).toBe(2);
    expect(app.resets).toEqual(["unauthorized"]);
    expect(app.client.identityEpoch).toBe(1);
    expect(renders.at(-1)).toEqual({ user: "alice", ...NOTHING });
    expect(hooks.messages.error).toBeInstanceOf(AuthError);
    expect(hooks.channel.error).toBeInstanceOf(AuthError);
    expect(hooks.receipts.error).toBeInstanceOf(AuthError);
  });

  it("loads everything again once the user signs in again", async () => {
    const app = await realClientSignedIn();
    await app.refuse();
    app.gateway.refuses = false;
    let signingIn!: Promise<void>;
    await settle(() => {
      signingIn = app.client.connect("alice");
    });
    await app.establish();
    await act(async () => signingIn);

    expect(app.resets).toEqual(["unauthorized", "signed_in"]);
    expect(renders.at(-1)).toEqual(app.loaded);
    expect(hooks.messages.error).toBeNull();
    expect(hooks.channel.error).toBeNull();
    expect(hooks.receipts.error).toBeNull();
  });
});

describe("a session the gateway refuses for good", () => {
  it("drops everything the user had loaded and reports the refusal", async () => {
    const app = await aliceSignedIn();
    app.answers.receipts = () => Promise.reject(new AuthError());
    renders = [];
    await settle(() => {
      app.client.emit("connectionState", "unauthorized");
      app.client.emit("identityReset", "unauthorized");
    });

    expect(renders.at(-1)).toEqual({ user: "alice", ...NOTHING });
    expect(hooks.messages).toMatchObject({ status: "error", messages: [] });
    expect(hooks.messages.error).toBeInstanceOf(AuthError);
    expect(hooks.channel.error).toBeInstanceOf(AuthError);
    expect(hooks.receipts.error).toBeInstanceOf(AuthError);
  });
});

describe("a client connected as another user behind the provider", () => {
  it("drops the previous user's state and loads the channel again", async () => {
    const app = await aliceSignedIn();
    app.answers.messages = async () => ({
      messages: [makeMessage(9, { content: "for bob" })],
      hasMore: false,
    });
    app.answers.channel = async () => channelFor("bob");
    app.answers.receipts = async () => [{ userId: "dave", lastReadMsgId: 9 }];
    await settle(() => app.client.emit("identityReset", "switched"));

    expect(renders.at(-1)).toEqual({
      user: "alice",
      ...NOTHING,
      messages: ["for bob"],
      receipts: [["dave", 9]],
      channel: "bob's view",
    });
  });
});
