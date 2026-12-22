import { isKithwireApiError, isKithwireError } from "./errors";

/**
 * How a request that is safe to repeat is retried after a 429, a 502, a 503,
 * a 504, a network failure or an attempt that got no answer in time.
 */
export interface RetryOptions {
  /** Attempts after the first; 0 turns retries off. Default 2. */
  maxRetries?: number;
  /** The first backoff, doubled per attempt. Default 250 ms. */
  baseDelayMs?: number;
  /** The longest wait before one retry; a longer `Retry-After` is not waited for. Default 5000 ms. */
  maxDelayMs?: number;
}

export interface RetryPolicy {
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

const nonNegative = (
  value: number | undefined,
  fallback: number,
  name: string,
) => {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0)
    throw new TypeError(`retry.${name} must be a non-negative number`);
  return value;
};

export const resolveRetryPolicy = (
  options: RetryOptions = {},
): RetryPolicy => ({
  maxRetries: Math.floor(nonNegative(options.maxRetries, 2, "maxRetries")),
  baseDelayMs: nonNegative(options.baseDelayMs, 250, "baseDelayMs"),
  maxDelayMs: nonNegative(options.maxDelayMs, 5000, "maxDelayMs"),
});

// Too many requests, and the three ways a proxy or the gateway says "not now".
const RETRIED_STATUSES = [429, 502, 503, 504];

const isTransient = (error: unknown): boolean =>
  isKithwireError(error, "network") ||
  isKithwireError(error, "timeout") ||
  (isKithwireApiError(error) && RETRIED_STATUSES.includes(error.status));

/**
 * How long to wait before retry number `retried + 1` of a request that failed
 * with `error`; undefined when it must not be retried. The wait is half the
 * exponential backoff plus a random share of the other half, and never less
 * than the response's `Retry-After`.
 */
export function retryDelayMs(
  error: unknown,
  retried: number,
  policy: RetryPolicy,
  random: () => number,
): number | undefined {
  if (retried >= policy.maxRetries || !isTransient(error)) return undefined;
  const asked =
    isKithwireApiError(error) && error.retryAfter !== undefined
      ? error.retryAfter * 1000
      : 0;
  // The caller can schedule a long wait better than a blocked call can.
  if (asked > policy.maxDelayMs) return undefined;
  const backoff = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * 2 ** retried,
  );
  return Math.max(asked, backoff / 2 + (random() * backoff) / 2);
}
