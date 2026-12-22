import { describe, expect, it, vi } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { RequestSupersededError } from "../client/errors";
import { deferred, flush } from "../testing";
import { FetchStub } from "./support/fetch-stub";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const channelId = "12345678-1234-1234-1234-123456789abc";
const channel = {
  id: channelId,
  type: "group",
  status: "active",
  participants: [],
};
const message = {
  id: 7,
  channel_id: channelId,
  sender_id: "alice",
  type: "text",
  content: "alice's message",
  created_at: "2026-10-03T00:00:00Z",
  updated_at: "2026-10-03T00:00:00Z",
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200 });

function fixture(provider: () => Promise<string> = async () => "token") {
  const transport = new StubTransport(true);
  const network = new FetchStub();
  const client = new ChatClientImpl(
    transport,
    "http://gw",
    provider,
    memoryStorage().storage,
    {},
    { fetch: network.fetch },
  );
  return { client, transport, network };
}

async function connectAs(
  client: ChatClientImpl,
  transport: StubTransport,
  userId: string,
) {
  const connecting = client.connect(userId);
  await flush();
  transport.emit({
    type: "connection.established",
    user_id: userId,
    connected_at: "2026-10-03T00:00:00Z",
  });
  await connecting;
}

/** A fetch whose single response the test releases. */
function heldResponse(network: FetchStub) {
  const response = deferred<Response>();
  const fetcher = vi.fn(() => response.promise);
  network.use(fetcher);
  return { fetcher, respond: response.resolve };
}

interface Request {
  name: string;
  execute: (client: ChatClientImpl) => Promise<unknown>;
  response: () => Response;
}

const reads: Request[] = [
  {
    name: "a channel",
    execute: (client) => client.getChannel(channelId),
    response: () => json(channel),
  },
  {
    name: "a history page",
    execute: (client) => client.getMessages(channelId, { limit: 50 }),
    response: () => json({ messages: [message], has_more: false }),
  },
  {
    name: "search results",
    execute: (client) => client.searchMessages(channelId, "alice"),
    response: () => json({ messages: [message] }),
  },
  {
    name: "read receipts",
    execute: (client) => client.getReadReceipts(channelId),
    response: () =>
      json({ receipts: [{ user_id: "carol", last_read_msg_id: 7 }] }),
  },
  {
    name: "an upload URL",
    execute: (client) =>
      client.requestUpload(channelId, {
        fileName: "scan.pdf",
        mimeType: "application/pdf",
        fileSize: 7,
      }),
    response: () =>
      json({
        upload_url: "http://storage/upload",
        storage_key: "key",
        expires_at: "2026-10-03T12:00:00Z",
      }),
  },
];

const writes: Request[] = [
  {
    name: "a channel creation",
    execute: (client) =>
      client.createChannel({ type: "group", participants: [] }),
    response: () => json(channel),
  },
  {
    name: "a channel update",
    execute: (client) => client.updateChannel(channelId, { metadata: {} }),
    response: () => json(channel),
  },
  {
    name: "a participant addition",
    execute: (client) =>
      client.addParticipant(channelId, { userId: "carol", role: "member" }),
    response: () => new Response(null, { status: 204 }),
  },
  {
    name: "a participant removal",
    execute: (client) => client.removeParticipant(channelId, "carol"),
    response: () => new Response(null, { status: 204 }),
  },
  {
    name: "a message edit",
    execute: (client) =>
      client.updateMessage(channelId, 7, { content: "edited" }),
    response: () => json(message),
  },
  {
    name: "a message deletion",
    execute: (client) => client.deleteMessage(channelId, 7),
    response: () => new Response(null, { status: 204 }),
  },
  {
    name: "a file message",
    execute: (client) =>
      client.sendFileMessage(channelId, {
        content: "scan.pdf",
        attachments: [
          {
            storageKey: "key",
            fileName: "scan.pdf",
            mimeType: "application/pdf",
            fileSize: 7,
          },
        ],
      }),
    response: () => json(message),
  },
];

describe("REST requests of a previous identity", () => {
  it.each([...reads, ...writes])(
    "does not deliver $name answered after another user connected",
    async ({ execute, response }) => {
      const { client, transport, network } = fixture();
      await connectAs(client, transport, "alice");
      const { respond } = heldResponse(network);
      const outcome = execute(client).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await flush();
      await connectAs(client, transport, "bob");
      respond(response());
      expect(await outcome).toEqual({
        error: expect.any(RequestSupersededError),
      });
    },
  );

  it.each([...reads, ...writes])(
    "does not transmit $name whose token arrives after another user connected",
    async ({ execute }) => {
      const slowToken = deferred<string>();
      let calls = 0;
      // Alice's token is slow; the REST request shares it. Bob's is not.
      const provider = () =>
        ++calls === 1 ? slowToken.promise : Promise.resolve("token");
      const { client, transport, network } = fixture(provider);
      const aliceConnecting = client.connect("alice").catch(() => {});
      const { fetcher } = heldResponse(network);
      const outcome = execute(client).catch((error: unknown) => error);
      await flush();
      await connectAs(client, transport, "bob");
      slowToken.resolve("alice's token");
      await aliceConnecting;
      expect(await outcome).toBeInstanceOf(RequestSupersededError);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("does not deliver a response that arrives after the session was refused", async () => {
    const { client, transport, network } = fixture();
    await connectAs(client, transport, "alice");
    const held = deferred<Response>();
    network.use((input) =>
      String(input).endsWith(`/channels/${channelId}`)
        ? held.promise
        : Promise.resolve(new Response("{}", { status: 401 })),
    );
    const outcome = client
      .getChannel(channelId)
      .catch((error: unknown) => error);
    await flush();
    await client.getReadReceipts(channelId).catch(() => {});
    expect(client.connectionState).toBe("unauthorized");
    held.resolve(json(channel));
    expect(await outcome).toBeInstanceOf(RequestSupersededError);
  });

  it("still delivers a request answered after the same user reconnects", async () => {
    const { client, transport, network } = fixture();
    await connectAs(client, transport, "alice");
    const { respond } = heldResponse(network);
    const request = client.getChannel(channelId);
    await flush();
    await client.disconnect();
    await connectAs(client, transport, "alice");
    respond(json(channel));
    await expect(request).resolves.toMatchObject({ id: channelId });
  });
});
