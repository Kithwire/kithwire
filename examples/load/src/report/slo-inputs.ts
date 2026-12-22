import type { LedgerTotals } from "../accounting/totals";
import type { Stats } from "../driver/stats";
import type { Observed } from "../slo";

const RATE_LIMITED = "4029";

export interface ErrorRate {
  errors: number;
  attempts: number;
  rate: number | undefined;
  /** 4029s of normal traffic, counted apart: the plan check should keep them at zero. */
  rateLimited: number;
}

/** Errors over attempts (sends, connects, REST calls) of normal traffic, excluding 4029. */
export function errorRate(totals: LedgerTotals, stats: Stats): ErrorRate {
  const normal = totals.sends.normal;
  const rejected = Object.entries(normal.rejected)
    .filter(([code]) => code !== RATE_LIMITED)
    .reduce((sum, [, count]) => sum + count, 0);
  const { counters } = stats;
  const errors = rejected + normal.timedOut + counters.sumPrefix("errors.");
  const attempts =
    normal.sent +
    stats.histogramCount("connect") +
    stats.histogramCount("reconnect") +
    counters.sumPrefix("errors.connect.") +
    counters.sumPrefix("errors.reconnect.") +
    counters.get("rest.requests");
  return {
    errors,
    attempts,
    rate: attempts === 0 ? undefined : errors / attempts,
    rateLimited:
      (normal.rejected[RATE_LIMITED] ?? 0) + counters.get("rateLimited.unref"),
  };
}

export function observe(
  stats: Stats,
  totals: LedgerTotals,
  drift: number | undefined,
): Observed {
  const { message, stream } = totals.deliveries;
  const observed: Observed = {
    lost: message.lost + stream.lost + stream.reordered,
    duplicates: message.duplicates + stream.duplicates,
  };
  const rate = errorRate(totals, stats).rate;
  if (rate !== undefined) observed.errorRate = rate;
  const p99 = {
    ack: stats.summary("ack")?.p99Ms,
    delivery: stats.summary("delivery")?.p99Ms,
    connect: stats.summary("connect")?.p99Ms,
    drift,
  };
  for (const [name, value] of Object.entries(p99))
    if (value !== undefined) observed[name as keyof typeof p99] = value;
  return observed;
}
