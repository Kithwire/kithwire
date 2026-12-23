import { describe, expect, it } from "vitest";
import {
  KithwireApiError,
  KithwireNetworkError,
  KithwireNotFoundError,
  KithwireRateLimitedError,
  KithwireTimeoutError,
} from "../errors";
import { IDEMPOTENT } from "../operations";
import {
  answer,
  createTestClient,
  failure,
  networkFailure,
  noAnswer,
  settle,
} from "./support/fake-gateway";
import { wireUser } from "./support/wire-fixtures";

const session = { token: "jwt", session_id: "s", expires_at: 1 };

describe("an idempotent request", () => {
  it.each([
    ["a 429", answer(429, { error: "Slow down" })],
    ["a 502", answer(502, "<html>Bad Gateway</html>")],
    ["a 503", answer(503, { error: "Busy" })],
    ["a 504", answer(504, "<html>Gateway Timeout</html>")],
    ["a network failure", networkFailure],
  ])(
    "is retried after %s, with a growing jittered backoff",
    async (_, reply) => {
      const { kithwire, gateway, clock } = createTestClient();
      gateway.script(reply, reply, answer(200, wireUser));

      const found = await settle(clock, kithwire.users.get("alice"));

      expect(found.id).toBe("alice");
      expect(gateway.requests).toHaveLength(3);
      // Half of 250 ms then 500 ms, plus the random half (random() is 0.5).
      expect(clock.waits).toEqual([187.5, 375]);
    },
  );

  it("is retried after an attempt that got no answer in time", async () => {
    const { kithwire, gateway, clock } = createTestClient({
      attemptTimeoutMs: 1000,
    });
    gateway.script(noAnswer, answer(200, wireUser));

    const found = await settle(clock, kithwire.users.get("alice"));

    expect(found.id).toBe("alice");
    expect(gateway.requests).toHaveLength(2);
    expect(clock.waits).toEqual([1000, 187.5]);
  });

  it("keeps one request id across its attempts", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(networkFailure, answer(200, wireUser));

    await settle(clock, kithwire.users.get("alice"));

    expect(
      gateway.requests.map((request) => request.headers["X-Request-Id"]),
    ).toEqual(["request-1", "request-1"]);
  });

  it("gives up after maxRetries and rejects with the last failure", async () => {
    const { kithwire, gateway, clock } = createTestClient({
      retry: { maxRetries: 3, baseDelayMs: 100, maxDelayMs: 300 },
    });
    gateway.script(answer(503, { error: "Busy" }));

    const outcome = settle(clock, kithwire.users.get("alice"));

    await expect(outcome).rejects.toBeInstanceOf(KithwireApiError);
    await expect(outcome).rejects.toMatchObject({ status: 503 });
    expect(gateway.requests).toHaveLength(4);
    // 100, 200, then capped at 300; three quarters of each.
    expect(clock.waits).toEqual([75, 150, 225]);
  });

  it("waits at least as long as Retry-After asks", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(
      answer(429, { error: "Slow down" }, { "retry-after": "2" }),
      answer(200, wireUser),
    );

    await settle(clock, kithwire.users.get("alice"));

    expect(clock.waits).toEqual([2000]);
  });

  it("does not wait for a Retry-After beyond maxDelayMs: the caller gets it instead", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(
      answer(429, { error: "Slow down" }, { "retry-after": "60" }),
    );

    const outcome = settle(clock, kithwire.users.get("alice"));

    await expect(outcome).rejects.toBeInstanceOf(KithwireRateLimitedError);
    await expect(outcome).rejects.toMatchObject({ retryAfter: 60 });
    expect(gateway.requests).toHaveLength(1);
    expect(clock.waits).toEqual([]);
  });

  it.each([400, 401, 403, 404, 409, 500, 501])(
    "is not retried after a %i",
    async (status) => {
      const { kithwire, gateway, clock } = createTestClient();
      gateway.script(answer(status, { error: "No" }));

      await expect(
        settle(clock, kithwire.users.get("alice")),
      ).rejects.toMatchObject({ status });
      expect(gateway.requests).toHaveLength(1);
    },
  );

  it("is not retried when retries are off", async () => {
    const { kithwire, gateway, clock } = createTestClient({
      retry: { maxRetries: 0 },
    });
    gateway.script(networkFailure, answer(200, wireUser));

    await expect(
      settle(clock, kithwire.users.get("alice")),
    ).rejects.toBeInstanceOf(KithwireNetworkError);
    expect(gateway.requests).toHaveLength(1);
  });

  it("covers writes that set a value and the participant upsert", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(networkFailure, answer(200, wireUser));
    await settle(clock, kithwire.users.upsert("alice", { nickname: "Alice" }));

    gateway.script(networkFailure, answer(201, { ok: true }));
    await settle(
      clock,
      kithwire.channels.participants.add("c", {
        userId: "alice",
        role: "member",
      }),
    );

    gateway.script(networkFailure, answer(204));
    await settle(clock, kithwire.channels.messages.delete("c", 7));

    expect(gateway.requests.map((request) => request.method)).toEqual([
      "PUT",
      "PUT",
      "POST",
      "POST",
      "DELETE",
      "DELETE",
    ]);
  });
});

describe("a request that is not safe to repeat", () => {
  it.each([
    ["a network failure", networkFailure, KithwireNetworkError],
    ["a 429", answer(429, { error: "Slow down" }), KithwireRateLimitedError],
    ["a 502", answer(502, { error: "Bad gateway" }), KithwireApiError],
    ["a 503", answer(503, { error: "Busy" }), KithwireApiError],
    ["no answer in time", noAnswer, KithwireTimeoutError],
  ])("is sent once, even after %s", async (_, reply, type) => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(reply, answer(200, session));

    await expect(
      settle(clock, kithwire.users.sessions.issue("alice")),
    ).rejects.toBeInstanceOf(type);
    expect(gateway.requests).toHaveLength(1);
  });

  it("is exactly: issuing a session, creating a Channel, creating, rolling and revoking a key, and creating, rolling, deleting and redelivering a webhook", () => {
    const once = Object.entries(IDEMPOTENT)
      .filter(([, idempotent]) => !idempotent)
      .map(([id]) => id);

    expect(once.sort()).toEqual([
      "admin.createChannel",
      "admin.issueSession",
      "apiKeys.create",
      "apiKeys.revoke",
      "apiKeys.roll",
      "push.remove",
      "push.test",
      "webhooks.create",
      "webhooks.redeliver",
      "webhooks.remove",
      "webhooks.rollSecret",
    ]);
  });
});

// A revoked key answers 404 to a second revocation, as an unknown key does. A
// retry could not tell the two apart, so the SDK never makes one.
describe("revoking an API key", () => {
  it("is not repeated when the first attempt may have been applied", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(networkFailure, answer(404, { error: "API key not found" }));

    await expect(
      settle(clock, kithwire.apiKeys.revoke("k")),
    ).rejects.toBeInstanceOf(KithwireNetworkError);
    expect(gateway.requests).toHaveLength(1);
  });

  it("reports the 404 of a key that was never there", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(answer(404, { error: "API key not found" }));

    const error = await failure(settle(clock, kithwire.apiKeys.revoke("k")));

    expect(error).toBeInstanceOf(KithwireNotFoundError);
    expect(gateway.requests).toHaveLength(1);
  });
});
