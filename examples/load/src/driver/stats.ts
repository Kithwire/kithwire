import { type CounterSnapshot, Counters } from "../metrics/counters";
import {
  Histogram,
  type HistogramSnapshot,
  type LatencySummary,
} from "../metrics/histogram";
import {
  Throughput,
  type ThroughputSeries,
  type ThroughputSnapshot,
} from "../metrics/throughput";

export const HISTOGRAM_NAMES = [
  "connect",
  "reconnect",
  "recovery",
  "ack",
  "ack.noisy",
  "ack.replay",
  "delivery",
  "delivery.noisy",
  "stream",
  "sync",
  "rest.history",
  "rest.search",
] as const;
export type HistogramName = (typeof HISTOGRAM_NAMES)[number];

export interface StatsSnapshot {
  histograms: Partial<Record<HistogramName, HistogramSnapshot>>;
  counters: CounterSnapshot;
  throughput: ThroughputSnapshot;
}

/** Latencies, counters and per-second rates; workers fill one each and the parent merges them. */
export class Stats {
  readonly counters = new Counters();
  readonly throughput = new Throughput();
  private readonly histograms = new Map<HistogramName, Histogram>();

  constructor(private readonly now: () => number) {}

  latency(name: HistogramName, ms: number): void {
    let histogram = this.histograms.get(name);
    if (!histogram) {
      histogram = new Histogram();
      this.histograms.set(name, histogram);
    }
    histogram.record(Math.max(0, ms));
  }

  count(key: string, amount = 1): void {
    this.counters.add(key, amount);
  }

  tick(series: ThroughputSeries, amount = 1): void {
    this.throughput.add(series, this.now(), amount);
  }

  /** An error the SLO counts: by name in the counters and per second in the "errors" series. */
  error(key: string): void {
    this.counters.add(`errors.${key}`);
    this.tick("errors");
  }

  merge(snapshot: StatsSnapshot): void {
    for (const name of HISTOGRAM_NAMES) {
      const histogram = snapshot.histograms[name];
      if (!histogram) continue;
      const existing = this.histograms.get(name);
      if (existing) existing.merge(histogram);
      else this.histograms.set(name, Histogram.from(histogram));
    }
    this.counters.merge(snapshot.counters);
    this.throughput.merge(snapshot.throughput);
  }

  histogramCount(name: HistogramName): number {
    return this.histograms.get(name)?.count ?? 0;
  }

  summary(name: HistogramName): LatencySummary | undefined {
    return this.histograms.get(name)?.summary();
  }

  summaries(): Partial<Record<HistogramName, LatencySummary>> {
    const result: Partial<Record<HistogramName, LatencySummary>> = {};
    for (const [name, histogram] of this.histograms) {
      const summary = histogram.summary();
      if (summary) result[name] = summary;
    }
    return result;
  }

  snapshot(): StatsSnapshot {
    const histograms: StatsSnapshot["histograms"] = {};
    for (const [name, histogram] of this.histograms)
      histograms[name] = histogram.snapshot();
    return {
      histograms,
      counters: this.counters.snapshot(),
      throughput: this.throughput.snapshot(),
    };
  }
}
