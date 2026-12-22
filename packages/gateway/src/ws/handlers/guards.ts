import { Effect } from "effect";
import { RateLimited } from "../protocol-errors";

// Refuses a frame once one of RateLimiters' checks is spent; `ref` is the
// frame's, echoed in the refusal.
export const requireWithinRateLimit = Effect.fnUntraced(function* (
  withinLimit: Effect.Effect<boolean>,
  ref: string | undefined,
) {
  if (yield* withinLimit) return;
  return yield* new RateLimited({ ref, message: "Rate limit exceeded" });
});
