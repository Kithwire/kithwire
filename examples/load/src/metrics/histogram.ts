// Log-linear buckets in microseconds: exact below 64 µs, then 64 linear
// sub-buckets per power of two, so any recorded value is within 1/64 (1.6 %).
const SUB_BUCKET_BITS = 6;
const SUB_BUCKETS = 2 ** SUB_BUCKET_BITS;
const UNITS_PER_MS = 1000;

export interface HistogramSnapshot {
  counts: Array<[index: number, count: number]>;
  total: number;
  sum: number;
  min: number;
  max: number;
}

export interface LatencySummary {
  count: number;
  meanMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  p999Ms: number;
  maxMs: number;
}

function exponentOf(value: number): number {
  let exponent = Math.floor(Math.log2(value));
  if (2 ** exponent > value) exponent--;
  else if (2 ** (exponent + 1) <= value) exponent++;
  return exponent;
}

export function bucketIndex(units: number): number {
  if (units < SUB_BUCKETS) return units;
  const exponent = exponentOf(units);
  const width = 2 ** (exponent - SUB_BUCKET_BITS);
  const sub = Math.floor((units - 2 ** exponent) / width);
  return SUB_BUCKETS * (exponent - SUB_BUCKET_BITS + 1) + sub;
}

export function bucketUpperBound(index: number): number {
  if (index < SUB_BUCKETS) return index;
  const exponent = Math.floor(index / SUB_BUCKETS) - 1 + SUB_BUCKET_BITS;
  const width = 2 ** (exponent - SUB_BUCKET_BITS);
  return 2 ** exponent + ((index % SUB_BUCKETS) + 1) * width - 1;
}

export class Histogram {
  private readonly counts = new Map<number, number>();
  private total = 0;
  private sum = 0;
  private min = Number.POSITIVE_INFINITY;
  private max = 0;

  static from(snapshot: HistogramSnapshot): Histogram {
    const histogram = new Histogram();
    histogram.merge(snapshot);
    return histogram;
  }

  get count(): number {
    return this.total;
  }

  record(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0)
      throw new RangeError(`Cannot record latency ${ms} ms`);
    const units = Math.round(ms * UNITS_PER_MS);
    const index = bucketIndex(units);
    this.counts.set(index, (this.counts.get(index) ?? 0) + 1);
    this.total++;
    this.sum += units;
    this.min = Math.min(this.min, units);
    this.max = Math.max(this.max, units);
  }

  merge(snapshot: HistogramSnapshot): void {
    for (const [index, count] of snapshot.counts)
      this.counts.set(index, (this.counts.get(index) ?? 0) + count);
    this.total += snapshot.total;
    this.sum += snapshot.sum;
    this.min = Math.min(this.min, snapshot.min);
    this.max = Math.max(this.max, snapshot.max);
  }

  /** The smallest bucket bound covering a `quantile` share of the values, capped at the maximum. */
  percentileMs(quantile: number): number {
    if (this.total === 0) throw new RangeError("Empty histogram");
    const rank = Math.max(1, Math.ceil(quantile * this.total));
    let seen = 0;
    for (const index of [...this.counts.keys()].sort((a, b) => a - b)) {
      seen += this.counts.get(index) ?? 0;
      if (seen >= rank)
        return Math.min(bucketUpperBound(index), this.max) / UNITS_PER_MS;
    }
    return this.max / UNITS_PER_MS;
  }

  summary(): LatencySummary | undefined {
    if (this.total === 0) return undefined;
    return {
      count: this.total,
      meanMs: this.sum / this.total / UNITS_PER_MS,
      p50Ms: this.percentileMs(0.5),
      p90Ms: this.percentileMs(0.9),
      p95Ms: this.percentileMs(0.95),
      p99Ms: this.percentileMs(0.99),
      p999Ms: this.percentileMs(0.999),
      maxMs: this.max / UNITS_PER_MS,
    };
  }

  snapshot(): HistogramSnapshot {
    return {
      counts: [...this.counts.entries()],
      total: this.total,
      sum: this.sum,
      min: this.min,
      max: this.max,
    };
  }
}
