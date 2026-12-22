import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { HttpClient } from "../client/http";
import { WebSocketTransport } from "../transport/websocket-transport";
import { FakeSockets } from "./support/fake-sockets";
import { memoryStorage } from "./support/memory-storage";
import { FetchStub } from "./support/fetch-stub";

const channelId = "12345678-1234-1234-1234-123456789abc";
const wire = (id = 20000) => ({
  id,
  channel_id: channelId,
  sender_id: "bob",
  type: "text",
  content: "fixture",
  created_at: "2026-10-03T00:00:00Z",
  updated_at: "2026-10-03T00:00:00Z",
});
let sockets = new FakeSockets();
let network = new FetchStub();
beforeEach(() => {
  sockets = new FakeSockets();
  network = new FetchStub();
});
afterEach(() => {
  vi.useRealTimers();
});
function fixture(provider: () => Promise<string>) {
  vi.useFakeTimers();
  const { storage, values } = memoryStorage();
  const client = new ChatClientImpl(
    new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
    "http://fixture",
    provider,
    storage,
    {},
    { fetch: network.fetch },
  );
  return { client, values };
}
async function start(client: ChatClientImpl) {
  const connecting = client.connect("alice");
  await vi.advanceTimersByTimeAsync(0);
  sockets.at(0).establish();
  await connecting;
}
async function automaticallyReconnect(client: ChatClientImpl) {
  const old = sockets.latest();
  old.serverClose(1006, "fixture network loss");
  await vi.advanceTimersByTimeAsync(1000);
  const reopened = sockets.latest();
  expect(reopened).not.toBe(old);
  reopened.establish();
  await vi.advanceTimersByTimeAsync(0);
  expect(client.connectionState).toBe("connected");
  return reopened;
}

describe("REST requests across automatic reconnect", () => {
  it("publishes the participant as stored now, so a changed Agent designation follows", async () => {
    const { client } = fixture(async () => "fixture-noncredential");
    await start(client);
    const updated = vi.fn();
    client.onParticipantUpdated(updated);
    sockets.at(0).receive({
      type: "participant.updated",
      channel_id: channelId,
      user_id: "bot",
      role: "member",
      joined_at: "2026-10-03T00:00:00Z",
      metadata: { agent: true },
    });
    expect(updated).toHaveBeenCalledWith(
      channelId,
      "bot",
      "member",
      expect.objectContaining({ isAgent: true, metadata: { agent: true } }),
    );
  });

  it("publishes participant role updates without inventing a join notification", async () => {
    const { client } = fixture(async () => "fixture-noncredential");
    await start(client);
    const joined = vi.fn();
    const updated = vi.fn();
    client.onParticipantJoined(joined);
    const unsubscribe = client.onParticipantUpdated(updated);
    sockets.at(0).receive({
      type: "participant.updated",
      channel_id: channelId,
      user_id: "bob",
      role: "reader",
      joined_at: "2026-10-03T00:00:00Z",
      metadata: {},
    });
    expect(updated).toHaveBeenCalledWith(
      channelId,
      "bob",
      "reader",
      expect.objectContaining({ userId: "bob", role: "reader" }),
    );
    expect(joined).not.toHaveBeenCalled();
    unsubscribe();
    sockets.at(0).receive({
      type: "participant.updated",
      channel_id: channelId,
      user_id: "bob",
      role: "writer",
      joined_at: "2026-10-03T00:00:00Z",
      metadata: {},
    });
    expect(updated).toHaveBeenCalledOnce();
    await client.disconnect();
  });
  const appliedRequests: Array<{
    name: string;
    execute: (client: ChatClientImpl) => Promise<unknown>;
    response: unknown;
  }> = [
    {
      name: "channel creation",
      execute: (client) =>
        client.createChannel({ type: "group", participants: [] }),
      response: {
        id: channelId,
        type: "group",
        status: "active",
        participants: [],
      },
    },
    {
      name: "message editing",
      execute: (client) =>
        client.updateMessage(channelId, 1, { content: "edited" }),
      response: { ...wire(1), content: "edited" },
    },
    {
      name: "participant addition",
      execute: (client) =>
        client.addParticipant(channelId, { userId: "bob", role: "member" }),
      response: undefined,
    },
    {
      name: "upload URL issuance",
      execute: (client) =>
        client.requestUpload(channelId, {
          fileName: "fixture.txt",
          mimeType: "text/plain",
          fileSize: 7,
        }),
      response: {
        upload_url: "http://fixture/upload",
        storage_key: "fixture",
        expires_at: "2026-10-03T12:00:00Z",
      },
    },
    {
      name: "channel retrieval",
      execute: (client) => client.getChannel(channelId),
      response: {
        id: channelId,
        type: "group",
        status: "active",
        participants: [],
      },
    },
  ];
  it.each(appliedRequests)(
    "accepts successful $name across a socket reconnect",
    async ({ execute, response }) => {
      let respond!: (response: Response) => void;
      const fetcher = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      );
      network.use(fetcher);
      const { client } = fixture(async () => "fixture-noncredential");
      await start(client);
      const request = execute(client);
      const completed = expect(request).resolves.toEqual(
        response === undefined ? undefined : expect.anything(),
      );
      await vi.advanceTimersByTimeAsync(0);
      await automaticallyReconnect(client);
      respond(
        response === undefined
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify(response), { status: 200 }),
      );
      await completed;
      expect(fetcher).toHaveBeenCalledOnce();
      await client.disconnect();
    },
  );

  it("reconnects with the token the identity holds, without asking the provider", async () => {
    const provider = vi
      .fn()
      .mockResolvedValueOnce("fixture-initial")
      .mockResolvedValue("fixture-unexpected");
    const { client } = fixture(provider);
    await start(client);
    const reopened = await automaticallyReconnect(client);
    expect(reopened.protocols).toContain("kithwire-token.fixture-initial");
    expect(provider).toHaveBeenCalledOnce();
    await client.disconnect();
  });

  it("lets an automatic reconnect share a REST refresh in flight, asking the provider once for it", async () => {
    let releaseRefresh!: (token: string) => void;
    const provider = vi
      .fn()
      .mockResolvedValueOnce("fixture-initial")
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            releaseRefresh = resolve;
          }),
      )
      .mockResolvedValue("fixture-unexpected");
    const answers = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValue(
        new Response(
          JSON.stringify({ id: channelId, type: "group", participants: [] }),
          { status: 200 },
        ),
      );
    network.use(answers);
    const { client } = fixture(provider);
    await start(client);
    const request = client.getChannel(channelId);
    await vi.advanceTimersByTimeAsync(0);
    expect(provider).toHaveBeenCalledTimes(2);
    const old = sockets.latest();
    old.serverClose(1006, "fixture network loss");
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets.latest()).toBe(old);
    releaseRefresh("fixture-refreshed");
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets.latest().protocols).toContain(
      "kithwire-token.fixture-refreshed",
    );
    await expect(request).resolves.toMatchObject({ id: channelId });
    expect(answers.mock.calls[1]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer fixture-refreshed",
    });
    expect(provider).toHaveBeenCalledTimes(2);
    await client.disconnect();
  });

  it("rejects old public history across automatic reconnect without poisoning the next sync cursor", async () => {
    let respond!: (response: Response) => void;
    network.use(
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      ),
    );
    const { client } = fixture(async () => "fixture-noncredential");
    await start(client);
    const result = client.getMessages(channelId, { limit: 100 }).then(
      (value) => ({ value, error: undefined }),
      (error) => ({ value: undefined, error }),
    );
    await vi.advanceTimersByTimeAsync(0);
    await automaticallyReconnect(client);
    respond(
      new Response(JSON.stringify({ messages: [wire()], has_more: true }), {
        status: 200,
      }),
    );
    const outcome = await result;
    expect.soft(outcome.error?.message).toBe("Request superseded");
    expect.soft(outcome.value).toBeUndefined();
    const next = await automaticallyReconnect(client);
    expect.soft(next.frames).toEqual([]);
    await client.disconnect();
  });

  it("keeps standalone HttpClient REST history functional without a generation getter", async () => {
    network.use(
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ messages: [wire(1)], has_more: false }),
            { status: 200 },
          ),
      ),
    );
    const http = new HttpClient(
      "http://fixture",
      async () => "fixture-noncredential",
      { fetch: network.fetch },
    );
    await expect(
      http.getMessages(channelId, { limit: 100 }),
    ).resolves.toMatchObject({ messages: [{ id: 1 }], hasMore: false });
  });

  it("allows a disconnected ChatClient to make a fresh REST-only history request", async () => {
    network.use(
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ messages: [wire(1)], has_more: false }),
            { status: 200 },
          ),
      ),
    );
    const { client } = fixture(async () => "fixture-noncredential");
    await expect(
      client.getMessages(channelId, { limit: 100 }),
    ).resolves.toMatchObject({ messages: [{ id: 1 }], hasMore: false });
    expect(client.connectionState).toBe("disconnected");
    await client.disconnect();
  });
});
