import type { Message } from "../types/message";
import type { Timers } from "./deps";
import { HttpResponseError } from "./http";

export interface RecoveryPage {
  messages: Message[];
  hasMore: boolean;
}

/**
 * One latest-page fetch. It is tracked until it settles, even after its
 * waiters gave up, because a provider or fetch may ignore the abort signal and
 * a second request must not overlap it.
 */
export interface RecoveryRequest {
  settled: boolean;
  result?: RecoveryPage;
  /** The gateway answered 403 or 404: the channel is gone for this user. */
  unavailable?: boolean;
  waiters: Set<() => void>;
}

export function trackRecoveryRequest(
  page: Promise<RecoveryPage>,
  onSettled: (request: RecoveryRequest) => void,
): RecoveryRequest {
  const request: RecoveryRequest = { settled: false, waiters: new Set() };
  const settle = (result?: RecoveryPage, unavailable = false) => {
    request.result = result;
    request.unavailable = unavailable;
    request.settled = true;
    onSettled(request);
    for (const waiter of [...request.waiters]) waiter();
    request.waiters.clear();
  };
  void page.then(
    (result) => settle(result),
    (error) =>
      settle(
        undefined,
        error instanceof HttpResponseError && [403, 404].includes(error.status),
      ),
  );
  return request;
}

/** Resolves with the page once the request settles, or with nothing once aborted. */
export function waitForRecoveryRequest(
  request: RecoveryRequest,
  signal: AbortSignal,
): Promise<RecoveryPage | undefined> {
  if (request.settled || signal.aborted)
    return Promise.resolve(signal.aborted ? undefined : request.result);
  return new Promise((resolve) => {
    const finish = () => {
      request.waiters.delete(finish);
      signal.removeEventListener("abort", finish);
      resolve(signal.aborted ? undefined : request.result);
    };
    request.waiters.add(finish);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/** Waits `delay` ms, or less once aborted. */
export function abortableDelay(
  timers: Timers,
  delay: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      timers.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = timers.setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
  });
}
