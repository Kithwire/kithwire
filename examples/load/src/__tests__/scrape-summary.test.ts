import { describe, expect, it } from "vitest";
import { largestDrift, summarizeScrapes } from "../metrics/scrape-summary";
import type { ScrapePoint } from "../metrics/scraper";

const point = (at: number, rss: number, sent: number): ScrapePoint => ({
  at,
  gauges: { process_resident_memory_bytes: rss },
  counters: { kithwire_messages_sent_total: sent },
  histograms: {},
  frames: {},
});

describe("summarizeScrapes", () => {
  it("measures counters across the traffic window, bracketed by the nearest scrapes", () => {
    const points = [0, 5, 10, 15, 20].map((s) => point(s * 1000, 100, s * 10));
    const summary = summarizeScrapes(points, 0, { from: 7000, to: 12000 });
    expect(summary.points).toBe(3);
    expect(summary.counters["kithwire_messages_sent_total"]).toEqual({
      delta: 100,
      perSec: 10,
    });
  });

  it("computes soak drift from the window only, ignoring the warm-up before it", () => {
    const warmUp = [point(0, 10, 0), point(1000, 50, 0)];
    const flat = Array.from({ length: 8 }, (_, i) =>
      point(2000 + i * 1000, 100, 0),
    );
    const summary = summarizeScrapes([...warmUp, ...flat], 0, {
      from: 2000,
      to: 9000,
    });
    expect(summary.gauges["process_resident_memory_bytes"]?.drift).toBe(0);
    expect(largestDrift(summary)).toBe(0);
  });

  it("reports growth as drift relative to the first quarter", () => {
    const growing = Array.from({ length: 8 }, (_, i) =>
      point(i * 1000, i < 4 ? 100 : 120, 0),
    );
    const summary = summarizeScrapes(growing, 0, { from: 0, to: 7000 });
    expect(largestDrift(summary)).toBeCloseTo(0.2);
  });

  it("has no drift with fewer than 8 scrapes in the window", () => {
    const short = [0, 1, 2].map((s) => point(s * 1000, 100 + s, 0));
    expect(
      largestDrift(summarizeScrapes(short, 0, { from: 0, to: 2000 })),
    ).toBeUndefined();
  });
});
