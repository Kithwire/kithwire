import { describe, expect, it } from "vitest";
import {
  cumulativeHistogram,
  histogramDelta,
  histogramQuantile,
  metricValue,
  parsePrometheus,
} from "../metrics/prometheus";

const exposition = (
  count: number,
  low: number,
  sum: number,
) => `# HELP kithwire_db_query_seconds Repository call duration
# TYPE kithwire_db_query_seconds histogram
kithwire_db_query_seconds_bucket{le="0.001"} ${low}
kithwire_db_query_seconds_bucket{le="0.01"} ${count}
kithwire_db_query_seconds_bucket{le="+Inf"} ${count}
kithwire_db_query_seconds_sum ${sum}
kithwire_db_query_seconds_count ${count}
# TYPE kithwire_ws_connections gauge
kithwire_ws_connections 42
process_open_fds{pid="1",note="a \\"quoted\\" \\\\ value"} 17 1700000000000
`;

describe("parsePrometheus", () => {
  it("reads names, labels with escapes, values and skips comments and timestamps", () => {
    const samples = parsePrometheus(exposition(10, 4, 0.02));
    expect(metricValue(samples, "kithwire_ws_connections")).toBe(42);
    const fds = samples.find((sample) => sample.name === "process_open_fds");
    expect(fds).toEqual({
      name: "process_open_fds",
      labels: { pid: "1", note: 'a "quoted" \\ value' },
      value: 17,
    });
  });

  it("reads +Inf, -Inf and NaN", () => {
    const values = parsePrometheus("a +Inf\nb -Inf\nc NaN\n").map(
      (s) => s.value,
    );
    expect(values[0]).toBe(Number.POSITIVE_INFINITY);
    expect(values[1]).toBe(Number.NEGATIVE_INFINITY);
    expect(values[2]).toBeNaN();
  });

  it("refuses malformed lines with their line number", () => {
    expect(() => parsePrometheus("ok 1\nnot a sample\n")).toThrow(/line 2/);
    expect(() => parsePrometheus("m{le=0.1} 1")).toThrow(/line 1/);
  });

  it("answers undefined for an absent metric", () => {
    expect(metricValue(parsePrometheus("a 1"), "b")).toBeUndefined();
  });
});

describe("histogram helpers", () => {
  it("rebuilds a cumulative histogram and the window between two scrapes", () => {
    const before = cumulativeHistogram(
      parsePrometheus(exposition(10, 4, 0.02)),
      "kithwire_db_query_seconds",
    )!;
    const after = cumulativeHistogram(
      parsePrometheus(exposition(30, 14, 0.1)),
      "kithwire_db_query_seconds",
    )!;
    expect(before.buckets).toEqual([
      [0.001, 4],
      [0.01, 10],
      [Number.POSITIVE_INFINITY, 10],
    ]);
    const delta = histogramDelta(before, after);
    expect(delta.count).toBe(20);
    expect(delta.sum).toBeCloseTo(0.08, 10);
    expect(delta.buckets).toEqual([
      [0.001, 10],
      [0.01, 20],
      [Number.POSITIVE_INFINITY, 20],
    ]);
  });

  it("interpolates quantiles inside the bucket like histogram_quantile", () => {
    const histogram = {
      buckets: [
        [0.001, 10],
        [0.01, 20],
        [Number.POSITIVE_INFINITY, 20],
      ] as Array<[number, number]>,
      count: 20,
      sum: 0,
    };
    expect(histogramQuantile(histogram, 0.5)).toBeCloseTo(0.001, 10);
    expect(histogramQuantile(histogram, 0.75)).toBeCloseTo(0.0055, 10);
    expect(histogramQuantile({ ...histogram, count: 0 }, 0.5)).toBeUndefined();
  });

  it("answers the highest finite bound when the quantile falls in +Inf", () => {
    const histogram = {
      buckets: [
        [0.1, 1],
        [Number.POSITIVE_INFINITY, 10],
      ] as Array<[number, number]>,
      count: 10,
      sum: 0,
    };
    expect(histogramQuantile(histogram, 0.99)).toBe(0.1);
  });
});
