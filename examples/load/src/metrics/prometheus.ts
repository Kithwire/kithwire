export interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export interface CumulativeHistogram {
  /** Cumulative counts by upper bound, ascending, ending with +Inf. */
  buckets: Array<[le: number, count: number]>;
  count: number;
  sum: number;
}

const SAMPLE_LINE =
  /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+(\S+)(?:\s+-?\d+)?$/;
const LABEL = /\s*([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"\s*(?:,|$)/y;

function parseValue(text: string, line: number): number {
  if (text === "+Inf") return Number.POSITIVE_INFINITY;
  if (text === "-Inf") return Number.NEGATIVE_INFINITY;
  if (text === "NaN") return Number.NaN;
  const value = Number(text);
  if (Number.isNaN(value))
    throw new Error(`Prometheus line ${line}: bad value "${text}"`);
  return value;
}

function unescape(value: string): string {
  return value.replace(/\\(.)/g, (_, char: string) =>
    char === "n" ? "\n" : char,
  );
}

function parseLabels(text: string, line: number): Record<string, string> {
  const labels: Record<string, string> = {};
  LABEL.lastIndex = 0;
  while (LABEL.lastIndex < text.length) {
    const match = LABEL.exec(text);
    if (!match) throw new Error(`Prometheus line ${line}: bad labels`);
    labels[match[1]!] = unescape(match[2]!);
  }
  return labels;
}

/** Parses the Prometheus text exposition format (0.0.4); comments and TYPE/HELP lines are skipped. */
export function parsePrometheus(text: string): Sample[] {
  const samples: Sample[] = [];
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const match = SAMPLE_LINE.exec(line);
    if (!match) throw new Error(`Prometheus line ${index + 1}: "${line}"`);
    samples.push({
      name: match[1]!,
      labels: parseLabels(match[2] ?? "", index + 1),
      value: parseValue(match[3]!, index + 1),
    });
  });
  return samples;
}

/** The sum over all label sets of a metric, or undefined when it is absent. */
export function metricValue(
  samples: readonly Sample[],
  name: string,
): number | undefined {
  const matching = samples.filter((sample) => sample.name === name);
  if (matching.length === 0) return undefined;
  return matching.reduce((total, sample) => total + sample.value, 0);
}

export function cumulativeHistogram(
  samples: readonly Sample[],
  name: string,
): CumulativeHistogram | undefined {
  const byBound = new Map<number, number>();
  for (const sample of samples) {
    if (sample.name !== `${name}_bucket`) continue;
    const le = parseValue(sample.labels["le"] ?? "", 0);
    byBound.set(le, (byBound.get(le) ?? 0) + sample.value);
  }
  const count = metricValue(samples, `${name}_count`);
  const sum = metricValue(samples, `${name}_sum`);
  if (byBound.size === 0 || count === undefined || sum === undefined)
    return undefined;
  const buckets = [...byBound.entries()].sort(([a], [b]) => a - b);
  return { buckets, count, sum };
}

/** What was observed between two scrapes of the same histogram. */
export function histogramDelta(
  before: CumulativeHistogram,
  after: CumulativeHistogram,
): CumulativeHistogram {
  const earlier = new Map(before.buckets);
  return {
    buckets: after.buckets.map(([le, count]) => [
      le,
      count - (earlier.get(le) ?? 0),
    ]),
    count: after.count - before.count,
    sum: after.sum - before.sum,
  };
}

/** Linear interpolation inside the bucket holding the quantile, as PromQL's histogram_quantile does. */
export function histogramQuantile(
  histogram: CumulativeHistogram,
  quantile: number,
): number | undefined {
  if (histogram.count === 0) return undefined;
  const rank = quantile * histogram.count;
  let lower = 0;
  let below = 0;
  for (const [le, count] of histogram.buckets) {
    if (count >= rank) {
      if (le === Number.POSITIVE_INFINITY) return lower;
      const inBucket = count - below;
      return inBucket === 0
        ? le
        : lower + ((le - lower) * (rank - below)) / inBucket;
    }
    lower = le;
    below = count;
  }
  return lower;
}
