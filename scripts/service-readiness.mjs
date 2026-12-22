import { setTimeout } from "node:timers/promises";

function requireAlive(name, isAlive) {
  if (!isAlive()) throw new Error(`${name} exited before readiness`);
}

export async function waitForReadiness({
  name,
  probe,
  isAlive = () => true,
  timeoutMs = 60_000,
  intervalMs = 250,
  shouldRetry = () => true,
}) {
  const deadline = Date.now() + timeoutMs;
  let lastFailure = "not ready";
  let lastMeaningfulFailure;
  while (Date.now() < deadline) {
    requireAlive(name, isAlive);
    const remainingMs = deadline - Date.now();
    let ready = false;
    try {
      await probe(Math.min(2_000, remainingMs));
      ready = true;
    } catch (error) {
      if (!shouldRetry(error)) throw error;
      const aborted = ["AbortError", "TimeoutError"].includes(error.name);
      // A request cut short by the overall deadline should not obscure the
      // useful failure from an earlier completed probe.
      const deadlineAbort = aborted && remainingMs <= 2_000;
      lastFailure = deadlineAbort
        ? (lastMeaningfulFailure ?? error.message)
        : error.message;
      if (!aborted) lastMeaningfulFailure = error.message;
    }
    requireAlive(name, isAlive);
    if (ready) return;
    await setTimeout(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
  }
  throw new Error(`${name} readiness timed out: ${lastFailure}`);
}

export async function fetchReady(url, timeoutMs, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs))),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  return response;
}
