import { describe, expect, it } from "vitest";
import {
  KithwireAbortError,
  KithwireApiError,
  KithwireTimeoutError,
} from "../errors";
import {
  answer,
  collect,
  createTestClient,
  failure,
  flush,
  networkFailure,
  noAnswer,
  settle,
  stalled,
} from "./support/fake-gateway";
import { page, wireUser } from "./support/wire-fixtures";

const session = { token: "jwt", session_id: "s", expires_at: 1 };

describe("signal", () => {
  it("rejects at once when it is already aborted, and sends nothing", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, wireUser));
    const reason = new Error("The page was closed");

    const error = await failure(
      kithwire.users.get("alice", { signal: AbortSignal.abort(reason) }),
    );

    expect(error).toBeInstanceOf(KithwireAbortError);
    expect(error).toMatchObject({ code: "aborted", reason, cause: reason });
    expect(gateway.requests).toEqual([]);
  });

  it("aborts the request in flight and rejects with the caller's reason", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    let fetchAborted = false;
    gateway.script((request) => {
      request.signal.addEventListener("abort", () => {
        fetchAborted = true;
      });
      return noAnswer(request);
    });
    const controller = new AbortController();
    const reason = new Error("The user navigated away");

    const call = failure(
      kithwire.users.get("alice", { signal: controller.signal }),
    );
    await flush();
    controller.abort(reason);
    const error = await call;

    expect(error).toBeInstanceOf(KithwireAbortError);
    expect(error).not.toBeInstanceOf(KithwireTimeoutError);
    expect(error).toMatchObject({
      name: "KithwireAbortError",
      code: "aborted",
      reason,
      method: "GET",
      requestId: "request-1",
    });
    expect(fetchAborted).toBe(true);
    // The attempt's own timer went with it.
    expect(clock.pending).toBe(0);
  });

  it("reports a deadline signal as aborted, with its TimeoutError as the reason", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(noAnswer);
    const controller = new AbortController();
    const deadline = new DOMException("The deadline passed", "TimeoutError");

    const call = failure(
      kithwire.users.get("alice", { signal: controller.signal }),
    );
    await flush();
    controller.abort(deadline);

    expect(await call).toMatchObject({ code: "aborted", reason: deadline });
  });

  it("rejects even when fetch ignores the abort", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(stalled);
    const controller = new AbortController();

    const call = failure(
      kithwire.users.get("alice", { signal: controller.signal }),
    );
    await flush();
    controller.abort();

    expect(await call).toBeInstanceOf(KithwireAbortError);
  });

  it("rejects at once during a retry's wait, and sends nothing more", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(networkFailure, answer(200, wireUser));
    const controller = new AbortController();
    const reason = new Error("Shutting down");

    const call = failure(
      kithwire.users.get("alice", { signal: controller.signal }),
    );
    await flush();
    expect(clock.pending).toBe(1);
    controller.abort(reason);
    const error = await call;

    expect(error).toBeInstanceOf(KithwireAbortError);
    expect(error).toMatchObject({ reason });
    expect(gateway.requests).toHaveLength(1);
    expect(clock.pending).toBe(0);
  });

  it("stops a walk over every page", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(
      answer(200, page([wireUser], "next")),
      answer(200, page([wireUser])),
    );
    const controller = new AbortController();
    const seen: string[] = [];

    const walk = (async () => {
      for await (const user of kithwire.users.listAll(
        {},
        { signal: controller.signal },
      )) {
        seen.push(user.id);
        controller.abort();
      }
    })();

    await expect(walk).rejects.toBeInstanceOf(KithwireAbortError);
    expect(seen).toEqual(["alice"]);
    expect(gateway.requests).toHaveLength(1);
  });

  it("does not disturb a call that settled before it fired", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, wireUser));
    const controller = new AbortController();

    const found = await kithwire.users.get("alice", {
      signal: controller.signal,
    });
    controller.abort();

    expect(found.id).toBe("alice");
  });
});

describe("timeoutMs", () => {
  it("bounds the whole call: its attempts and the waits between them", async () => {
    const { kithwire, gateway, clock } = createTestClient({
      timeoutMs: 1000,
      attemptTimeoutMs: 600,
    });
    gateway.script(noAnswer);

    const error = await failure(settle(clock, kithwire.users.get("alice")));

    // 600 ms for the first attempt, a 187.5 ms wait, and what was left for the second.
    expect(error).toBeInstanceOf(KithwireTimeoutError);
    expect(error).toMatchObject({ code: "timeout", timeoutMs: 1000 });
    expect(clock.now()).toBe(1000);
    expect(gateway.requests).toHaveLength(2);
    expect(clock.pending).toBe(0);
  });

  it("is 30 seconds for a call and 10 for an attempt unless set", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(noAnswer);

    const retried = await failure(settle(clock, kithwire.users.get("alice")));
    expect(retried).toMatchObject({ code: "timeout", timeoutMs: 30_000 });
    expect(clock.now()).toBe(30_000);
    expect(gateway.requests).toHaveLength(3);

    const once = await failure(settle(clock, kithwire.apiKeys.revoke("k")));
    expect(once).toMatchObject({ code: "timeout", timeoutMs: 10_000 });
  });

  it("gives a call that is sent once a single attempt's time", async () => {
    const { kithwire, gateway, clock } = createTestClient({
      attemptTimeoutMs: 400,
    });
    gateway.script(noAnswer, answer(200, session));

    const error = await failure(
      settle(clock, kithwire.users.sessions.issue("alice")),
    );

    expect(error).toMatchObject({ code: "timeout", timeoutMs: 400 });
    expect(clock.now()).toBe(400);
    expect(gateway.requests).toHaveLength(1);
  });

  it("can be set for one request, attempts included", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(noAnswer);

    const whole = await failure(
      settle(clock, kithwire.users.get("alice", { timeoutMs: 50 })),
    );
    expect(whole).toMatchObject({ code: "timeout", timeoutMs: 50 });
    expect(clock.now()).toBe(50);

    const attempt = await failure(
      settle(
        clock,
        kithwire.users.sessions.issue("alice", {}, { attemptTimeoutMs: 20 }),
      ),
    );
    expect(attempt).toMatchObject({ code: "timeout", timeoutMs: 20 });
  });

  it("does not start a wait that would outlast it: the last failure is the answer", async () => {
    const { kithwire, gateway, clock } = createTestClient({ timeoutMs: 300 });
    gateway.script(answer(503, { error: "Busy" }, { "retry-after": "1" }));

    const error = await failure(settle(clock, kithwire.users.get("alice")));

    expect(error).toBeInstanceOf(KithwireApiError);
    expect(error).toMatchObject({ status: 503, retryAfter: 1 });
    expect(gateway.requests).toHaveLength(1);
    expect(clock.waits).toEqual([]);
  });

  it("rejects even when fetch ignores the abort", async () => {
    const { kithwire, gateway, clock } = createTestClient({
      retry: { maxRetries: 0 },
    });
    gateway.script(stalled);

    await expect(
      settle(clock, kithwire.users.get("alice")),
    ).rejects.toBeInstanceOf(KithwireTimeoutError);
  });

  it.each([
    ["timeoutMs", 0],
    ["timeoutMs", Number.NaN],
    ["attemptTimeoutMs", -1],
  ])("refuses %s %d before sending anything", async (name, value) => {
    const { kithwire, gateway } = createTestClient();

    await expect(
      kithwire.users.get("alice", { [name]: value }),
    ).rejects.toThrow(
      new TypeError(`Kithwire Admin API: ${name} must be a positive number`),
    );
    expect(gateway.requests).toEqual([]);
  });
});

describe("requestId", () => {
  it("is sent with every attempt and named by the failure", async () => {
    const { kithwire, gateway, clock } = createTestClient();
    gateway.script(networkFailure, answer(404, { error: "User not found" }));

    const error = await failure(
      settle(clock, kithwire.users.get("alice", { requestId: "job-7/step-2" })),
    );

    expect(
      gateway.requests.map((request) => request.headers["X-Request-Id"]),
    ).toEqual(["job-7/step-2", "job-7/step-2"]);
    expect(error).toMatchObject({ requestId: "job-7/step-2" });
  });

  it("goes with every page of a walk", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(
      answer(200, page([wireUser], "next")),
      answer(200, page([wireUser])),
    );

    await collect(kithwire.users.listAll({}, { requestId: "export-1" }));

    expect(
      gateway.requests.map((request) => request.headers["X-Request-Id"]),
    ).toEqual(["export-1", "export-1"]);
  });

  it.each([
    ["empty", ""],
    ["longer than the gateway keeps", "x".repeat(129)],
    ["not a header value", "line\nbreak"],
  ])("is refused when %s, before sending anything", async (_, requestId) => {
    const { kithwire, gateway } = createTestClient();

    await expect(kithwire.users.get("alice", { requestId })).rejects.toThrow(
      TypeError,
    );
    expect(gateway.requests).toEqual([]);
  });
});
