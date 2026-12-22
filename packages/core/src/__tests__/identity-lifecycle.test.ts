import { describe, expect, it } from "vitest";
import { AuthError } from "../client/auth-error";
import { ChatClientImpl } from "../client/chat-client-impl";
import type { IdentityReset } from "../client/chat-events";
import { RequestSupersededError } from "../client/errors";
import { storageScope } from "../storage/kithwire-keys";
import { deferred, flush } from "../testing";
import { FetchStub } from "./support/fetch-stub";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const channelId = "12345678-1234-1234-1234-123456789abc";
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200 });
const receipts = (userId: string) =>
  json({ receipts: [{ user_id: userId, last_read_msg_id: 4 }] });
const unauthorized = () => new Response("{}", { status: 401 });

function fixture() {
  const transport = new StubTransport(true);
  const network = new FetchStub();
  const { storage, values } = memoryStorage();
  const requests: string[] = [];
  const answer = { with: async (): Promise<Response> => receipts("carol") };
  network.use(async (input) => {
    requests.push(String(input));
    return answer.with();
  });
  const client = new ChatClientImpl(
    transport,
    "http://gw",
    async () => "token",
    storage,
    {},
    { fetch: network.fetch },
  );
  const resets: IdentityReset[] = [];
  client.onIdentityReset((reason) => resets.push(reason));
  const establish = async (connecting: Promise<void>, userId: string) => {
    await flush();
    transport.emit({
      type: "connection.established",
      user_id: userId,
      connected_at: "2026-10-03T00:00:00Z",
    });
    await connecting;
  };
  const signIn = (userId: string) => establish(client.connect(userId), userId);
  return {
    client,
    transport,
    answer,
    requests,
    resets,
    values,
    establish,
    signIn,
  };
}

describe("the signed-in identity", () => {
  it("is another one for the same user id in another Application", async () => {
    const f = fixture();
    f.client.configure({ applicationId: "shop" });
    await f.signIn("alice");
    const held = deferred<Response>();
    f.answer.with = () => held.promise;
    const asked = f.client.getReadReceipts(channelId);
    await flush();

    f.client.configure({ applicationId: "support" });
    const switching = f.client.connect("alice");
    expect(f.client.identityEpoch).toBe(1);
    expect(f.resets).toEqual(["switched"]);
    held.resolve(receipts("shop's reader"));
    await expect(asked).rejects.toBeInstanceOf(RequestSupersededError);
    await f.establish(switching, "alice");
  });

  it("keeps the Application it signed in to while the next one is being configured", async () => {
    const f = fixture();
    f.client.configure({ applicationId: "shop" });
    await f.signIn("alice");
    f.transport.change("reconnecting");
    f.client
      .sendMessage(channelId, { content: "for shop" })
      .promise.catch(() => {});
    f.client.configure({ applicationId: "support" });
    f.client
      .sendMessage(channelId, { content: "also for shop" })
      .promise.catch(() => {});

    const scope = storageScope({
      gatewayUrl: "http://gw",
      applicationId: "shop",
      userId: "alice",
    });
    const queued = [...f.values.keys()].filter((key) =>
      key.startsWith("kithwire_queue_"),
    );
    expect(queued).toHaveLength(2);
    for (const key of queued) expect(key).toContain(scope);
  });

  it("is the same one when the same user of the same Application connects again", async () => {
    const f = fixture();
    f.client.configure({ applicationId: "shop" });
    await f.signIn("alice");
    await f.client.disconnect();
    f.client.configure({ applicationId: "shop" });
    await f.signIn("alice");
    expect(f.client.identityEpoch).toBe(0);
    expect(f.resets).toEqual([]);
  });
});

describe("a session the gateway refuses for good", () => {
  async function refused() {
    const f = fixture();
    await f.signIn("alice");
    f.answer.with = async () => unauthorized();
    await expect(f.client.getReadReceipts(channelId)).rejects.toBeInstanceOf(
      AuthError,
    );
    expect(f.resets).toEqual(["unauthorized"]);
    expect(f.client.identityEpoch).toBe(1);
    return f;
  }

  it("ends the identity once, however many requests follow", async () => {
    const f = await refused();
    const asked = f.requests.length;
    for (let attempt = 0; attempt < 3; attempt += 1)
      await expect(f.client.getReadReceipts(channelId)).rejects.toBeInstanceOf(
        AuthError,
      );
    await expect(
      f.client.getMessages(channelId, { limit: 1 }),
    ).rejects.toBeInstanceOf(AuthError);

    expect(f.requests.length).toBe(asked);
    expect(f.resets).toEqual(["unauthorized"]);
    expect(f.client.identityEpoch).toBe(1);
  });

  it("is ended once when the socket is refused after the REST request was", async () => {
    const f = await refused();
    f.transport.change("unauthorized");
    expect(f.resets).toEqual(["unauthorized"]);
    expect(f.client.identityEpoch).toBe(1);
  });

  it("asks the gateway again once the user signs in again, and says so", async () => {
    const f = await refused();
    f.answer.with = async () => receipts("carol");
    const signingIn = f.client.connect("alice");
    expect(f.resets).toEqual(["unauthorized", "signed_in"]);
    expect(f.client.identityEpoch).toBe(2);
    expect(f.client.connectionState).not.toBe("unauthorized");
    await expect(f.client.getReadReceipts(channelId)).resolves.toEqual([
      { userId: "carol", lastReadMsgId: 4 },
    ]);
    await f.establish(signingIn, "alice");
  });

  it("names the user it is signed in as, and nobody once it is refused", async () => {
    const f = fixture();
    expect(f.client.userId).toBeUndefined();
    await f.signIn("alice");
    expect(f.client.userId).toBe("alice");
    f.transport.change("unauthorized");
    expect(f.client.userId).toBeUndefined();
    const signingIn = f.client.connect("bob");
    expect(f.client.userId).toBe("bob");
    await f.establish(signingIn, "bob");
  });
});

describe("a connect() another connect() overtook", () => {
  it("rejects instead of reporting the other user's connection as its own", async () => {
    const f = fixture();
    const alice = f.client.connect("alice");
    const outcome = alice.then(
      () => "connected",
      (error: unknown) => error,
    );
    await flush();
    const bob = f.client.connect("bob");
    await flush();
    f.transport.emit({
      type: "connection.established",
      user_id: "bob",
      connected_at: "2026-10-03T00:00:00Z",
    });
    await bob;

    expect(await outcome).toBeInstanceOf(RequestSupersededError);
    expect(JSON.parse(f.values.get("kithwire_meta") ?? "{}")).toMatchObject({
      scope: storageScope({ gatewayUrl: "http://gw", userId: "bob" }),
    });
  });

  it("rejects when a disconnect() ends it before the gateway answered", async () => {
    const f = fixture();
    const connecting = f.client.connect("alice");
    const outcome = connecting.then(
      () => "connected",
      (error: unknown) => error,
    );
    await flush();
    await f.client.disconnect();
    expect(await outcome).toBeInstanceOf(RequestSupersededError);
    expect(f.values.has("kithwire_meta")).toBe(false);
  });
});

describe("a REST request that fails after another user connected", () => {
  it("rejects as superseded when the network fails", async () => {
    const f = fixture();
    await f.signIn("alice");
    const held = deferred<Response>();
    f.answer.with = () => held.promise;
    const asked = f.client.getReadReceipts(channelId);
    await flush();
    const switching = f.client.connect("bob");
    held.reject(new TypeError("fetch failed"));
    await expect(asked).rejects.toBeInstanceOf(RequestSupersededError);
    await f.establish(switching, "bob");
  });

  it.each([
    ["an error body", 500],
    ["a result", 200],
  ])("rejects as superseded when %s cannot be read", async (_what, status) => {
    const f = fixture();
    await f.signIn("alice");
    const body = deferred<string>();
    f.answer.with = async () =>
      Object.assign(new Response(null, { status }), {
        text: () => body.promise,
        json: () => body.promise,
      });
    const asked = f.client.getReadReceipts(channelId);
    await flush();
    const switching = f.client.connect("bob");
    body.reject(new TypeError("terminated"));
    await expect(asked).rejects.toBeInstanceOf(RequestSupersededError);
    await f.establish(switching, "bob");
  });

  it("still reports the network failure to the user who asked", async () => {
    const f = fixture();
    await f.signIn("alice");
    f.answer.with = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(f.client.getReadReceipts(channelId)).rejects.toBeInstanceOf(
      TypeError,
    );
  });
});
