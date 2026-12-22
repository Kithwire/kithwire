import { describe, expect, it } from "vitest";
import { createAdminClient } from "@/api/admin-client";
import { AdminApiError } from "@/api/errors";
import { fakeAdminApi } from "./helpers/fake-admin-api";

const page = { messages: [], has_more: false };

function clientFor(routes: Record<string, unknown>) {
  const api = fakeAdminApi(routes);
  let signedOut = false;
  const client = createAdminClient({
    origin: "http://gateway.test",
    fetch: api.fetch,
    onUnauthorized: () => {
      signedOut = true;
    },
  });
  return { client, api, wasSignedOut: () => signedOut };
}

describe("Admin API client", () => {
  it("sends the Console session cookie to /admin/v1 on the configured origin", async () => {
    const urls: string[] = [];
    const api = fakeAdminApi({ "GET /me": { id: "op" } });
    const client = createAdminClient({
      origin: "http://gateway.test",
      fetch: (input, init) => {
        urls.push(input);
        return api.fetch(input, init);
      },
    });
    await client.me();
    expect(urls).toEqual(["http://gateway.test/admin/v1/me"]);
    expect(api.requests[0]?.credentials).toBe("include");
    expect(api.requests[0]?.headers["x-kithwire-console"]).toBe("1");
  });

  it("sends only the paging parameters for history: the gateway records the Content read", async () => {
    const { client, api } = clientFor({
      "GET /applications/sure/channels/c-1/messages": page,
    });
    await client.messages("sure", "c-1", { limit: 50 });
    await client.messages("sure", "c-1", { before: "120", limit: 50 });
    await client.messages("sure", "c-1", { after: "7" });
    const queries = api.requests.map((request) =>
      Object.fromEntries(request.query),
    );
    expect(queries).toEqual([
      { limit: "50" },
      { before: "120", limit: "50" },
      { after: "7" },
    ]);
  });

  it("reads the deployment audit log at /audit-events with its filters", async () => {
    const { client, api } = clientFor({
      "GET /audit-events": { items: [], next_cursor: null },
    });
    await client.deploymentAuditEvents({
      actor_type: "api_key",
      action: "operators.update",
      cursor: "next",
    });
    expect(
      api.requests.map(
        (request) => `${request.method} ${request.path}?${request.query}`,
      ),
    ).toEqual([
      "GET /audit-events?actor_type=api_key&action=operators.update&cursor=next",
    ]);
  });

  it("encodes ids in paths and passes only the filters that are set", async () => {
    const { client, api } = clientFor({
      "GET /applications/sure/users": { items: [], next_cursor: null },
      "GET /applications/sure/channels": { items: [], next_cursor: null },
      "GET /applications/sure/audit-events": { items: [], next_cursor: null },
      "DELETE /applications/sure/channels/c%201/participants/a%2Fb": {
        status: 204,
      },
    });
    await client.listUsers("sure", { q: "ann", cursor: "opaque==" });
    await client.listChannels("sure", {
      status: "active",
      sort: "last_activity",
      type: "",
    });
    await client.auditEvents("sure", {
      content_reads: true,
      actor_type: "operator",
    });
    await client.auditEvents("sure", { content_reads: false });
    await client.removeParticipant("sure", "c 1", "a/b");
    expect(
      api.requests.map(
        (request) => `${request.method} ${request.path}?${request.query}`,
      ),
    ).toEqual([
      "GET /applications/sure/users?q=ann&cursor=opaque%3D%3D",
      "GET /applications/sure/channels?status=active&sort=last_activity",
      "GET /applications/sure/audit-events?actor_type=operator&content_reads=true",
      "GET /applications/sure/audit-events?",
      "DELETE /applications/sure/channels/c%201/participants/a%2Fb?",
    ]);
  });

  it("sends mutations as JSON and answers a 204 with nothing", async () => {
    const { client, api } = clientFor({
      "POST /applications/sure/api-keys": { id: "k1", secret: "kithwire_sk_x" },
      "DELETE /applications/sure/api-keys/k1": { status: 204 },
      "PATCH /operators/op-2": { id: "op-2" },
    });
    const created = await client.createApiKey("sure", {
      name: "backend",
      grants: ["users.read"],
    });
    const revoked = await client.revokeApiKey("sure", "k1");
    await client.updateOperator("op-2", { disabled: true });
    expect(created.secret).toBe("kithwire_sk_x");
    expect(revoked).toBeUndefined();
    expect(api.requests.map((request) => request.body)).toEqual([
      { name: "backend", grants: ["users.read"] },
      undefined,
      { disabled: true },
    ]);
  });

  it("rejects a refusal with its status and the gateway's error message", async () => {
    const { client } = clientFor({
      "POST /applications": { status: 403, body: { error: "Action denied" } },
    });
    const refusal = await client
      .createApplication({ id: "x", name: "X" })
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(AdminApiError);
    expect(refusal).toMatchObject({ status: 403, message: "Action denied" });
  });

  it("falls back to the status line when a refusal is not JSON", async () => {
    const api = createAdminClient({
      origin: "",
      fetch: async () =>
        new Response("<html>bad gateway</html>", {
          status: 502,
          statusText: "Bad Gateway",
        }),
    });
    await expect(api.me()).rejects.toMatchObject({
      status: 502,
      message: "Bad Gateway",
    });
  });

  it("signs the Operator out on 401 and still rejects the request", async () => {
    const { client, wasSignedOut } = clientFor({
      "GET /me": { status: 401, body: { error: "Unauthorized" } },
    });
    await expect(client.me()).rejects.toMatchObject({
      status: 401,
      isUnauthorized: true,
    });
    expect(wasSignedOut()).toBe(true);
  });

  it("leaves the Operator signed in on other refusals", async () => {
    const { client, wasSignedOut } = clientFor({});
    await expect(client.application("missing")).rejects.toMatchObject({
      status: 404,
    });
    expect(wasSignedOut()).toBe(false);
  });

  it("propagates AbortSignal to the underlying fetch call", async () => {
    let seenSignal: AbortSignal | null | undefined;
    const client = createAdminClient({
      origin: "http://gateway.test",
      fetch: async (_input, init) => {
        seenSignal = init?.signal;
        return Response.json({ id: "op" });
      },
    });
    const controller = new AbortController();
    await client.me({ signal: controller.signal });
    expect(seenSignal).toBe(controller.signal);
  });
});
