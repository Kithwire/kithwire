import { describe, expect, it } from "vitest";
import { HttpClient, HttpResponseError } from "../client/http";
import { ChannelFullError } from "../client/errors";
import { FetchStub } from "./support/fetch-stub";

const channelId = "12345678-1234-1234-1234-123456789abc";
const refusal = {
  error: "Channel is full: a channel has at most 100 members",
  max_members: 100,
};
const carol = { userId: "carol", role: "member" };

function clientAnswering(status: number, body: string) {
  const network = new FetchStub();
  network.use(async () => new Response(body, { status }));
  return new HttpClient("http://gw", async () => "token", {
    fetch: network.fetch,
  });
}

describe("a channel at its member limit", () => {
  it("rejects addParticipant with ChannelFullError carrying the limit", async () => {
    const http = clientAnswering(400, JSON.stringify(refusal));

    const adding = http.addParticipant(channelId, carol);

    await expect(adding).rejects.toBeInstanceOf(ChannelFullError);
    await expect(adding).rejects.toMatchObject({
      name: "ChannelFullError",
      maxMembers: 100,
      message: refusal.error,
    });
  });

  it("rejects createChannel with ChannelFullError", async () => {
    const http = clientAnswering(400, JSON.stringify(refusal));

    await expect(
      http.createChannel({ type: "room", participants: [carol] }),
    ).rejects.toBeInstanceOf(ChannelFullError);
  });

  it.each([
    [
      "another 400",
      400,
      JSON.stringify({ error: "Participant is unknown in this application" }),
    ],
    ["the body on another status", 409, JSON.stringify(refusal)],
    [
      "a limit that is not a positive integer",
      400,
      JSON.stringify({ ...refusal, max_members: 0 }),
    ],
    ["a 400 that is not JSON", 400, "<html>Bad Request</html>"],
  ])("leaves %s an HttpResponseError", async (_, status, body) => {
    const http = clientAnswering(status, body);

    const adding = http.addParticipant(channelId, carol);

    await expect(adding).rejects.toBeInstanceOf(HttpResponseError);
    await expect(adding).rejects.toMatchObject({ status });
  });
});
