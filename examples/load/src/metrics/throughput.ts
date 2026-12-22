export const THROUGHPUT_SERIES = [
  "sent",
  "acked",
  "delivered",
  "stream.sent",
  "stream.received",
  "rest",
  "errors",
] as const;
export type ThroughputSeries = (typeof THROUGHPUT_SERIES)[number];

export type ThroughputSnapshot = Partial<
  Record<ThroughputSeries, Array<[second: number, count: number]>>
>;

export interface ThroughputSummary {
  seconds: number;
  total: number;
  meanPerSec: number;
  peakPerSec: number;
}

/** Event counts per whole epoch second, per series. */
export class Throughput {
  private readonly series = new Map<ThroughputSeries, Map<number, number>>();

  add(series: ThroughputSeries, atMs: number, amount = 1): void {
    const second = Math.floor(atMs / 1000);
    const buckets = this.series.get(series) ?? new Map<number, number>();
    buckets.set(second, (buckets.get(second) ?? 0) + amount);
    this.series.set(series, buckets);
  }

  merge(snapshot: ThroughputSnapshot): void {
    for (const name of THROUGHPUT_SERIES)
      for (const [second, count] of snapshot[name] ?? [])
        this.add(name, second * 1000, count);
  }

  snapshot(): ThroughputSnapshot {
    const result: ThroughputSnapshot = {};
    for (const [name, buckets] of this.series)
      result[name] = [...buckets.entries()];
    return result;
  }

  /** Rates over the whole seconds in [fromMs, toMs); quiet seconds count as zero. */
  summarize(
    fromMs: number,
    toMs: number,
  ): Partial<Record<ThroughputSeries, ThroughputSummary>> {
    const first = Math.floor(fromMs / 1000);
    const seconds = Math.max(1, Math.ceil(toMs / 1000) - first);
    const result: Partial<Record<ThroughputSeries, ThroughputSummary>> = {};
    for (const [name, buckets] of this.series) {
      let total = 0;
      let peak = 0;
      for (const [second, count] of buckets) {
        if (second < first || second >= first + seconds) continue;
        total += count;
        peak = Math.max(peak, count);
      }
      result[name] = {
        seconds,
        total,
        meanPerSec: total / seconds,
        peakPerSec: peak,
      };
    }
    return result;
  }
}
