import { describe, expect, it } from "vitest";
import { bucketIndex, bucketUpperBound, Histogram } from "../metrics/histogram";

const recordAll = (values: number[]) => {
  const histogram = new Histogram();
  for (const value of values) histogram.record(value);
  return histogram;
};

describe("Histogram", () => {
  it("keeps every bucket bound within 1/64 of the values it holds", () => {
    for (const units of [
      0, 1, 63, 64, 127, 128, 1000, 123_456, 9_876_543_210,
    ]) {
      const upper = bucketUpperBound(bucketIndex(units));
      expect(upper).toBeGreaterThanOrEqual(units);
      expect(upper - units).toBeLessThanOrEqual(Math.max(0, units / 64));
    }
  });

  it("reports percentiles of 1..1000 ms within 1.6 % and the exact maximum", () => {
    const summary = recordAll(
      Array.from({ length: 1000 }, (_, index) => index + 1),
    ).summary();
    expect(summary?.count).toBe(1000);
    expect(summary?.p50Ms).toBeCloseTo(500, -1);
    expect(Math.abs(summary!.p50Ms - 500) / 500).toBeLessThan(0.016);
    expect(Math.abs(summary!.p99Ms - 990) / 990).toBeLessThan(0.016);
    expect(Math.abs(summary!.p999Ms - 999) / 999).toBeLessThan(0.016);
    expect(summary?.maxMs).toBe(1000);
    expect(summary?.meanMs).toBeCloseTo(500.5, 6);
  });

  it("is exact for sub-64 µs values", () => {
    const summary = recordAll([0.001, 0.002, 0.003, 0.004]).summary();
    expect(summary?.p50Ms).toBe(0.002);
    expect(summary?.maxMs).toBe(0.004);
  });

  it("puts the tail in p99, not the median", () => {
    const values = [
      ...Array.from({ length: 990 }, () => 10),
      ...Array.from({ length: 10 }, () => 2000),
    ];
    const summary = recordAll(values).summary();
    expect(summary?.p50Ms).toBeCloseTo(10, 0);
    expect(summary?.p99Ms).toBeCloseTo(10, 0);
    expect(Math.abs(summary!.p999Ms - 2000) / 2000).toBeLessThan(0.016);
  });

  it("merges snapshots into the same distribution as recording everything in one", () => {
    const left = recordAll([1, 5, 9, 250]);
    const right = recordAll([3, 7, 1200]);
    const merged = Histogram.from(left.snapshot());
    merged.merge(right.snapshot());
    expect(merged.summary()).toEqual(
      recordAll([1, 5, 9, 250, 3, 7, 1200]).summary(),
    );
  });

  it("has no summary while empty", () => {
    expect(new Histogram().summary()).toBeUndefined();
  });

  it("rejects negative and non-finite latencies", () => {
    const histogram = new Histogram();
    expect(() => histogram.record(-1)).toThrow(RangeError);
    expect(() => histogram.record(Number.NaN)).toThrow(RangeError);
  });
});
