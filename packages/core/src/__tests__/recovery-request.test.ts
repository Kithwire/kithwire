import { afterEach, describe, expect, it, vi } from "vitest";
import { globalTimers } from "../client/deps";
import { HttpResponseError } from "../client/http";
import {
  abortableDelay,
  type RecoveryPage,
  trackRecoveryRequest,
  waitForRecoveryRequest,
} from "../client/recovery-request";

const page: RecoveryPage = { messages: [], hasMore: false };

afterEach(() => vi.useRealTimers());

describe("recovery requests", () => {
  it("hands every waiter the page once the request settles", async () => {
    const settled: unknown[] = [];
    const request = trackRecoveryRequest(Promise.resolve(page), (done) =>
      settled.push(done),
    );
    const results = await Promise.all([
      waitForRecoveryRequest(request, new AbortController().signal),
      waitForRecoveryRequest(request, new AbortController().signal),
    ]);
    expect(results).toEqual([page, page]);
    expect(settled).toEqual([request]);
    expect(request.waiters.size).toBe(0);
  });

  it("detaches an aborted waiter while the request stays pending", async () => {
    const request = trackRecoveryRequest(new Promise(() => {}), () => {});
    const controller = new AbortController();
    const waiting = waitForRecoveryRequest(request, controller.signal);
    expect(request.waiters.size).toBe(1);
    controller.abort();
    await expect(waiting).resolves.toBeUndefined();
    expect(request.waiters.size).toBe(0);
    expect(request.settled).toBe(false);
  });

  it.each([
    [403, true],
    [404, true],
    [503, false],
  ])("marks HTTP %i as unavailable: %s", async (status, unavailable) => {
    const request = trackRecoveryRequest(
      Promise.reject(new HttpResponseError(status, "")),
      () => {},
    );
    await waitForRecoveryRequest(request, new AbortController().signal);
    expect(request).toMatchObject({ settled: true, unavailable });
  });

  it("ends a delay early when aborted", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let done = false;
    void abortableDelay(globalTimers, 1000, controller.signal).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toBe(false);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });
});
