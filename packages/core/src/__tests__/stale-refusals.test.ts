import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "../client/auth-error";
import { ChatClientImpl } from "../client/chat-client-impl";
import { WebSocketTransport } from "../transport/websocket-transport";
import { FakeSockets } from "./support/fake-sockets";
import { FetchStub } from "./support/fetch-stub";
import { memoryStorage } from "./support/memory-storage";

let sockets = new FakeSockets();
let network = new FetchStub();
beforeEach(() => {
  sockets = new FakeSockets();
  network = new FetchStub();
});

const channelBody = () =>
  new Response(JSON.stringify({ id: "id", type: "group" }), { status: 200 });

const bearer = (init?: RequestInit) =>
  String((init?.headers as Record<string, string>)["Authorization"]);

function makeClient(provider: () => Promise<string>) {
  const client = new ChatClientImpl(
    new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
    "http://gw",
    provider,
    memoryStorage().storage,
    {},
    { fetch: network.fetch },
  );
  const authErrors: Error[] = [];
  client.onAuthError((error) => authErrors.push(error));
  return { client, authErrors };
}

async function connected(client: ChatClientImpl) {
  const connecting = client.connect("alice");
  await vi.waitFor(() => expect(sockets.all).toHaveLength(1));
  sockets.latest().establish();
  await connecting;
}

describe("a token held for no identity", () => {
  it("is not handed to the first user who signs in", async () => {
    let issued = 0;
    const provider = vi.fn(async () => `token-${++issued}`);
    network.use(async () => channelBody());
    const { client } = makeClient(provider);

    await client.getChannel("id");
    const connecting = client.connect("alice");
    await vi.waitFor(() => expect(sockets.all).toHaveLength(1));
    expect(sockets.latest().protocols).toContain("kithwire-token.token-2");
    expect(provider).toHaveBeenCalledTimes(2);
    sockets.latest().establish();
    await connecting;
    await client.disconnect();
  });
});

describe("a refusal of a token already replaced", () => {
  it("supersedes the stale REST retry and leaves the session working", async () => {
    let issued = 0;
    const provider = vi.fn(async () => `token-${++issued}`);
    let answerStale!: (response: Response) => void;
    let token2Calls = 0;
    network.use(async (_input, init) => {
      const auth = bearer(init);
      if (auth === "Bearer token-1") return new Response("{}", { status: 401 });
      if (auth === "Bearer token-2" && ++token2Calls === 1)
        return new Promise<Response>((resolve) => {
          answerStale = resolve;
        });
      if (auth === "Bearer token-2") return new Response("{}", { status: 401 });
      return channelBody();
    });
    const { client, authErrors } = makeClient(provider);
    await connected(client);

    const stale = client.getChannel("id");
    const staleOutcome = stale.then(
      () => "resolved",
      (error: unknown) => error,
    );
    await vi.waitFor(() => expect(token2Calls).toBe(1));
    await expect(client.getChannel("id")).resolves.toMatchObject({ id: "id" });
    expect(provider).toHaveBeenCalledTimes(3);

    answerStale(new Response("{}", { status: 401 }));
    const outcome = await staleOutcome;
    expect(outcome).not.toBeInstanceOf(AuthError);
    expect(outcome).toBeInstanceOf(Error);
    expect(authErrors).toHaveLength(0);
    expect(client.connectionState).toBe("connected");
    await expect(client.getChannel("id")).resolves.toMatchObject({ id: "id" });
    await client.disconnect();
  });

  it("reconnects the socket with the held replacement instead of ending the session", async () => {
    let issued = 0;
    const provider = vi.fn(async () => `token-${++issued}`);
    network.use(async (_input, init) =>
      bearer(init) === "Bearer token-3"
        ? channelBody()
        : new Response("{}", { status: 401 }),
    );
    const { client, authErrors } = makeClient(provider);
    await connected(client);

    sockets.at(0).reject();
    await vi.waitFor(() => expect(sockets.all).toHaveLength(2));
    expect(sockets.at(1).protocols).toContain("kithwire-token.token-2");
    await expect(client.getChannel("id")).resolves.toMatchObject({ id: "id" });

    sockets.at(1).reject();
    await vi.waitFor(() => expect(sockets.all).toHaveLength(3));
    expect(sockets.at(2).protocols).toContain("kithwire-token.token-3");
    expect(provider).toHaveBeenCalledTimes(3);
    sockets.at(2).establish();
    await vi.waitFor(() => expect(client.connectionState).toBe("connected"));
    expect(authErrors).toHaveLength(0);
    await client.disconnect();
  });

  it.each(["expired", "renewed"])(
    "checks a parallel REST refresh after two socket refusals (%s)",
    async (replacement) => {
      let finishRefresh!: (value: string) => void;
      const provider = vi
        .fn(async () => "expired")
        .mockResolvedValueOnce("expired")
        .mockResolvedValueOnce("expired")
        .mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              finishRefresh = resolve;
            }),
        );
      let calls = 0;
      network.use(async () =>
        ++calls === 1 ? new Response("{}", { status: 401 }) : channelBody(),
      );
      const { client, authErrors } = makeClient(provider);
      await connected(client);
      sockets.at(0).reject();
      await vi.waitFor(() => expect(sockets.all).toHaveLength(2));
      sockets.at(1).open();

      // REST drops the held credential before the new value is available.
      const lookup = client.getChannel("id").catch((error: unknown) => error);
      await vi.waitFor(() => expect(finishRefresh).toBeDefined());
      sockets.at(1).reject();
      finishRefresh(replacement);
      await lookup;

      if (replacement === "expired") {
        expect(sockets.all).toHaveLength(2);
        expect(client.connectionState).toBe("unauthorized");
        expect(authErrors).toHaveLength(1);
      } else {
        expect(sockets.at(2).protocols).toContain("kithwire-token.renewed");
        sockets.at(2).establish();
        expect(client.connectionState).toBe("connected");
        expect(authErrors).toHaveLength(0);
      }
      await client.disconnect();
    },
  );

  it("still ends the session when the socket's replacement is refused while current", async () => {
    let issued = 0;
    const provider = vi.fn(async () => `token-${++issued}`);
    network.use(async () => channelBody());
    const { client, authErrors } = makeClient(provider);
    await connected(client);

    sockets.at(0).reject();
    await vi.waitFor(() => expect(sockets.all).toHaveLength(2));
    sockets.at(1).reject();
    await vi.waitFor(() => expect(client.connectionState).toBe("unauthorized"));
    expect(authErrors).toHaveLength(1);
    expect(provider).toHaveBeenCalledTimes(2);
  });
});
