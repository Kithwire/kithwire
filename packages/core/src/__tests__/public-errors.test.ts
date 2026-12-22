import { describe, expect, it } from "vitest";
import * as core from "../index";
import { FetchStub } from "./support/fetch-stub";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

function clientAnswering(status: number, body: unknown) {
  const network = new FetchStub();
  network.use(async () => new Response(JSON.stringify(body), { status }));
  return new core.ChatClientImpl(
    new StubTransport(),
    "http://gw",
    async () => "token",
    memoryStorage().storage,
    {},
    { fetch: network.fetch },
  );
}

describe("the errors the client rejects with", () => {
  it("can be told apart from the package root: a refused REST request is an HttpResponseError with its status", async () => {
    const client = clientAnswering(403, { error: "Forbidden" });
    const failure = await client.getChannel("ch1").catch((error) => error);
    expect(failure).toBeInstanceOf(core.HttpResponseError);
    expect(failure).toMatchObject({ name: "HttpResponseError", status: 403 });
  });

  it("can be told apart from the package root: a response the gateway never sends is an InvalidPayloadError", async () => {
    const client = clientAnswering(200, { messages: [{ id: "nope" }] });
    await expect(client.searchMessages("ch1", "q")).rejects.toBeInstanceOf(
      core.InvalidPayloadError,
    );
  });

  it("are all exported from the package root", () => {
    const errors = Object.entries(core)
      .filter(
        ([, value]) =>
          typeof value === "function" && value.prototype instanceof Error,
      )
      .map(([name]) => name);
    expect(errors.sort()).toEqual([
      "AuthError",
      "CardActionError",
      "ChannelFullError",
      "ConnectionClosedError",
      "FrameDecodeError",
      "HttpResponseError",
      "InvalidPayloadError",
      "NotConnectedError",
      "ProtocolError",
      "RequestCancelledError",
      "RequestSupersededError",
      "SendExpiredError",
      "StoredSendsDiscardedError",
      "TimeoutError",
    ]);
  });
});
