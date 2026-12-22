import { describe, expect, it } from "vitest";
import {
  isKithwireApiError,
  isKithwireError,
  KithwireAbortError,
  KithwireApiError,
  KithwireBadRequestError,
  KithwireChannelFullError,
  KithwireConflictError,
  KithwireError,
  KithwireForbiddenError,
  KithwireNetworkError,
  KithwireNotFoundError,
  KithwireRateLimitedError,
  KithwireResponseError,
  KithwireTimeoutError,
  KithwireUnauthorizedError,
} from "../errors";
import {
  answer,
  createTestClient,
  failure,
  networkFailure,
  noAnswer,
  settle,
} from "./support/fake-gateway";
import { wireUser } from "./support/wire-fixtures";

describe("an error status", () => {
  it.each([
    [400, KithwireBadRequestError, "bad_request"],
    [401, KithwireUnauthorizedError, "unauthorized"],
    [403, KithwireForbiddenError, "forbidden"],
    [404, KithwireNotFoundError, "not_found"],
    [409, KithwireConflictError, "conflict"],
    [429, KithwireRateLimitedError, "rate_limited"],
  ] as const)("%i rejects with its own class", async (status, type, code) => {
    const { kithwire, gateway } = createTestClient({
      retry: { maxRetries: 0 },
    });
    gateway.script(answer(status, { error: "Refused for a reason" }));

    const error = await failure(kithwire.users.sessions.issue("alice"));

    expect(error).toBeInstanceOf(type);
    expect(error).toBeInstanceOf(KithwireApiError);
    expect(error).toBeInstanceOf(KithwireError);
    expect(error).toMatchObject({
      name: type.name,
      status,
      code,
      message: "Refused for a reason",
      body: { error: "Refused for a reason" },
      method: "POST",
      path: "/admin/v1/applications/demo/users/alice/session-tokens",
      requestId: "request-1",
      retryAfter: undefined,
    });
  });

  it("names the member limit of a full Channel", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(400, { error: "Channel is full", max_members: 100 }));

    const error = await failure(
      kithwire.channels.participants.add("c", {
        userId: "bob",
        role: "member",
      }),
    );

    expect(error).toBeInstanceOf(KithwireChannelFullError);
    expect(error).toBeInstanceOf(KithwireBadRequestError);
    expect(error).toMatchObject({ code: "channel_full", maxMembers: 100 });
  });

  it.each([
    [503, "service_unavailable"],
    [500, "server_error"],
    [502, "server_error"],
    [504, "server_error"],
    [418, "unexpected_status"],
  ] as const)("%i is a KithwireApiError coded %s", async (status, code) => {
    const { kithwire, gateway } = createTestClient({
      retry: { maxRetries: 0 },
    });
    gateway.script(answer(status, { error: "Unavailable" }));

    const error = await failure(kithwire.users.get("alice"));

    expect(error).toBeInstanceOf(KithwireApiError);
    expect(error).toMatchObject({ status, code, message: "Unavailable" });
  });

  it("keeps its status when a proxy answers without JSON", async () => {
    const { kithwire, gateway } = createTestClient({
      retry: { maxRetries: 0 },
    });
    gateway.script(answer(502, "<html>Bad Gateway</html>"));

    const error = await failure(kithwire.users.get("alice"));

    expect(error).toMatchObject({
      status: 502,
      message: "HTTP 502",
      body: undefined,
    });
  });

  it("reads Retry-After as seconds, given a number or a date", async () => {
    const { kithwire, gateway, clock } = createTestClient({
      retry: { maxRetries: 0 },
    });
    gateway.script(
      answer(429, { error: "Slow down" }, { "retry-after": "7" }),
      answer(
        503,
        { error: "Busy" },
        { "retry-after": new Date(clock.now() + 30_000).toUTCString() },
      ),
    );

    expect(await failure(kithwire.users.get("alice"))).toMatchObject({
      status: 429,
      retryAfter: 7,
    });
    expect(await failure(kithwire.users.get("alice"))).toMatchObject({
      status: 503,
      retryAfter: 30,
    });
  });
});

describe("a request without a response", () => {
  it("rejects with KithwireNetworkError carrying the cause", async () => {
    const { kithwire, gateway } = createTestClient({
      retry: { maxRetries: 0 },
    });
    gateway.script(networkFailure);

    const error = await failure(kithwire.users.get("alice"));

    expect(error).toBeInstanceOf(KithwireNetworkError);
    expect(error).toMatchObject({
      name: "KithwireNetworkError",
      code: "network",
      method: "GET",
      requestId: "request-1",
      cause: new TypeError("fetch failed"),
    });
  });

  it("rejects with KithwireTimeoutError once timeoutMs has passed, and aborts the request", async () => {
    const { kithwire, gateway, clock } = createTestClient({ timeoutMs: 2500 });
    let aborted = false;
    gateway.script((request) => {
      request.signal.addEventListener("abort", () => {
        aborted = true;
      });
      return noAnswer(request);
    });

    const error = await failure(settle(clock, kithwire.users.get("alice")));

    expect(error).toBeInstanceOf(KithwireTimeoutError);
    expect(error).toMatchObject({
      name: "KithwireTimeoutError",
      code: "timeout",
      timeoutMs: 2500,
    });
    expect(clock.waits).toEqual([2500]);
    expect(aborted).toBe(true);
  });
});

describe("a success the contract does not describe", () => {
  it("rejects with KithwireResponseError naming the field", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, { ...wireUser, status: "banned" }));

    const error = await failure(kithwire.users.get("alice"));

    expect(error).toBeInstanceOf(KithwireResponseError);
    expect(error).toMatchObject({
      code: "invalid_response",
      status: 200,
      requestId: "request-1",
      message: expect.stringContaining(
        "body.status is not one of active, disabled",
      ),
    });
  });

  it.each([
    ["a missing field", { ...wireUser, nickname: undefined }, "body.nickname"],
    ["a wrong type", { ...wireUser, metadata: [] }, "body.metadata"],
    ["no object at all", null, "body"],
  ])("refuses %s", async (_, body, field) => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, body));

    const error = await failure(kithwire.users.get("alice"));

    expect(error).toBeInstanceOf(KithwireResponseError);
    expect(error).toMatchObject({
      message: expect.stringContaining(`${field} is not`),
    });
  });

  it("names the item of a list that is wrong", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(
      answer(200, {
        items: [wireUser, { ...wireUser, id: 5 }],
        next_cursor: null,
      }),
    );

    const error = await failure(kithwire.users.list());

    expect(error).toMatchObject({
      message: expect.stringContaining("body.items[1].id is not a string"),
    });
  });

  it("refuses a body that is not JSON", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, "<html>ok</html>"));

    const error = await failure(kithwire.users.get("alice"));

    expect(error).toBeInstanceOf(KithwireResponseError);
    expect(error).toMatchObject({ status: 200 });
  });

  it("ignores fields a newer gateway adds", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, { ...wireUser, locale: "en" }));

    await expect(kithwire.users.get("alice")).resolves.not.toHaveProperty(
      "locale",
    );
  });
});

// `instanceof` asks which copy of this package made the error, and a process
// can hold two (one imported, one required). The guards ask the error itself.
describe("the guards", () => {
  const outcomes = async () => {
    const { kithwire, gateway, clock } = createTestClient({
      retry: { maxRetries: 0 },
    });
    gateway.script(
      answer(404, { error: "User not found" }),
      answer(400, { error: "Channel is full", max_members: 2 }),
      answer(503, { error: "Busy" }),
      networkFailure,
      noAnswer,
      answer(200, { nothing: "expected" }),
    );
    return {
      notFound: await failure(kithwire.users.get("alice")),
      channelFull: await failure(
        kithwire.channels.participants.add("c", { userId: "bob", role: "m" }),
      ),
      unavailable: await failure(kithwire.users.get("alice")),
      network: await failure(kithwire.users.get("alice")),
      timeout: await failure(settle(clock, kithwire.users.get("alice"))),
      invalid: await failure(kithwire.users.get("alice")),
      aborted: await failure(
        kithwire.users.get("alice", { signal: AbortSignal.abort() }),
      ),
    };
  };

  it("recognise every failure of a call, and nothing else", async () => {
    const errors = await outcomes();

    for (const error of Object.values(errors))
      expect(isKithwireError(error)).toBe(true);
    for (const other of [
      new Error("Refused"),
      new TypeError("fetch failed"),
      { code: "not_found", status: 404, message: "User not found" },
      "not_found",
      null,
      undefined,
    ])
      expect(isKithwireError(other)).toBe(false);
  });

  it("tell an answer of the gateway from a call without one", async () => {
    const errors = await outcomes();

    expect(
      Object.entries(errors)
        .filter(([, error]) => isKithwireApiError(error))
        .map(([name]) => name),
    ).toEqual(["notFound", "channelFull", "unavailable"]);
  });

  it("match an error by its code", async () => {
    const errors = await outcomes();

    expect(
      Object.fromEntries(
        Object.entries(errors).map(([name, error]) => [
          name,
          isKithwireError(error) ? error.code : undefined,
        ]),
      ),
    ).toEqual({
      notFound: "not_found",
      channelFull: "channel_full",
      unavailable: "service_unavailable",
      network: "network",
      timeout: "timeout",
      invalid: "invalid_response",
      aborted: "aborted",
    });
    expect(isKithwireError(errors.notFound, "not_found")).toBe(true);
    expect(isKithwireError(errors.notFound, "forbidden")).toBe(false);
    // A code is exact: a full Channel is not a plain bad request.
    expect(isKithwireError(errors.channelFull, "bad_request")).toBe(false);
    expect(isKithwireError(new Error("not_found"), "not_found")).toBe(false);
  });

  it("narrow to the class the code names", async () => {
    const { channelFull, timeout, aborted } = await outcomes();

    expect(
      isKithwireError(channelFull, "channel_full") && channelFull.maxMembers,
    ).toBe(2);
    expect(isKithwireError(timeout, "timeout") && timeout.timeoutMs).toBe(
      10_000,
    );
    expect(aborted).toBeInstanceOf(KithwireAbortError);
  });
});

describe("createKithwireServer", () => {
  it.each(["baseUrl", "apiKey", "applicationId"] as const)(
    "requires %s",
    (name) => {
      expect(() => createTestClient({ [name]: " " })).toThrow(
        new TypeError(`createKithwireServer: ${name} is required`),
      );
    },
  );

  it.each(["timeoutMs", "attemptTimeoutMs"] as const)(
    "refuses a %s that is not positive",
    (name) => {
      expect(() => createTestClient({ [name]: 0 })).toThrow(
        new TypeError(
          `createKithwireServer: ${name} must be a positive number`,
        ),
      );
    },
  );

  it("accepts a base URL with a trailing slash and encodes ids in the path", async () => {
    const { kithwire, gateway } = createTestClient({
      baseUrl: "https://kithwire.test/",
    });
    gateway.script(answer(200, wireUser));

    await kithwire.users.get("user/42 ü");

    expect(gateway.requests[0]?.path).toBe(
      "/admin/v1/applications/demo/users/user%2F42%20%C3%BC",
    );
  });

  it("refuses an empty id before sending anything", async () => {
    const { kithwire, gateway } = createTestClient();

    await expect(kithwire.users.get("")).rejects.toThrow(
      new TypeError("Kithwire Admin API: userId is required"),
    );
    expect(gateway.requests).toEqual([]);
  });
});
