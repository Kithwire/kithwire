import { histogramDelta, histogramQuantile } from "./prometheus";
import type { ScrapePoint } from "./scraper";
import {
  type StatementSummary,
  summarizeStatements,
} from "./statement-summary";

export interface SeriesSummary {
  first: number;
  last: number;
  min: number;
  max: number;
  mean: number;
  /** Mean of the last quarter of the traffic window's points relative to the first quarter's; needs at least 8 points. */
  drift?: number;
}

export interface ScrapeSummary {
  /** Scrapes from the last one before the traffic window to the first one after it. */
  points: number;
  failures: number;
  gauges: Record<string, SeriesSummary>;
  postgres: Record<string, SeriesSummary>;
  /** `<container> cpu cores` and `<container> memory bytes` from docker stats. */
  containers: Record<string, SeriesSummary>;
  counters: Record<string, Rate>;
  /** kithwire_ws_frames_total by `type/result`. */
  frames: Record<string, Rate>;
  histograms: Record<string, HistogramSummary>;
  statements: StatementSummary | undefined;
}

export interface Rate {
  delta: number;
  perSec: number;
}

export interface HistogramSummary {
  count: number;
  meanMs: number;
  p50Ms?: number;
  p99Ms?: number;
}

/** Below this many scrapes the quarters are too short for drift to mean anything. */
const DRIFT_MIN_POINTS = 8;

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

export function summarizeSeries(values: readonly number[]): SeriesSummary {
  return {
    first: values[0]!,
    last: values[values.length - 1]!,
    min: values.reduce((a, b) => Math.min(a, b)),
    max: values.reduce((a, b) => Math.max(a, b)),
    mean: mean(values),
  };
}

export function driftOf(values: readonly number[]): number | undefined {
  if (values.length < DRIFT_MIN_POINTS) return undefined;
  const quarter = Math.floor(values.length / 4);
  const head = mean(values.slice(0, quarter));
  const tail = mean(values.slice(-quarter));
  return head === 0 ? undefined : (tail - head) / head;
}

type Read = (point: ScrapePoint) => Record<string, number> | undefined;

function valuesOf(points: readonly ScrapePoint[], read: Read, name: string) {
  return points.flatMap((point) => {
    const value = read(point)?.[name];
    return value === undefined ? [] : [value];
  });
}

function seriesOf(
  bracketed: readonly ScrapePoint[],
  inside: readonly ScrapePoint[],
  read: Read,
): Record<string, SeriesSummary> {
  const names = new Set(
    bracketed.flatMap((point) => Object.keys(read(point) ?? {})),
  );
  const result: Record<string, SeriesSummary> = {};
  for (const name of names) {
    const summary = summarizeSeries(valuesOf(bracketed, read, name));
    const drift = driftOf(valuesOf(inside, read, name));
    result[name] = drift === undefined ? summary : { ...summary, drift };
  }
  return result;
}

/** The window's scrapes plus the nearest one on each side, so deltas cover all of it. */
function bracket(points: readonly ScrapePoint[], window: Window) {
  let first = 0;
  points.forEach((point, index) => {
    if (point.at <= window.from) first = index;
  });
  const after = points.findIndex((point) => point.at >= window.to);
  return points.slice(first, after === -1 ? points.length : after + 1);
}

export interface Window {
  from: number;
  to: number;
}

function rates(
  first: Record<string, number>,
  last: Record<string, number>,
  seconds: number,
): Record<string, Rate> {
  const result: Record<string, Rate> = {};
  for (const [name, value] of Object.entries(last)) {
    const delta = value - (first[name] ?? 0);
    if (delta !== 0 || name in first)
      result[name] = { delta, perSec: delta / seconds };
  }
  return result;
}

function histograms(
  first: ScrapePoint,
  last: ScrapePoint,
): Record<string, HistogramSummary> {
  const result: Record<string, HistogramSummary> = {};
  for (const [name, after] of Object.entries(last.histograms)) {
    const before = first.histograms[name];
    const delta = before ? histogramDelta(before, after) : after;
    if (delta.count === 0) continue;
    const p50 = histogramQuantile(delta, 0.5);
    const p99 = histogramQuantile(delta, 0.99);
    result[name] = {
      count: delta.count,
      meanMs: (delta.sum / delta.count) * 1000,
      ...(p50 === undefined ? {} : { p50Ms: p50 * 1000 }),
      ...(p99 === undefined ? {} : { p99Ms: p99 * 1000 }),
    };
  }
  return result;
}

function containerValues(point: ScrapePoint) {
  const values: Record<string, number> = {};
  for (const [name, sample] of Object.entries(point.containers ?? {})) {
    values[`${name} cpu cores`] = sample.cpuCores;
    values[`${name} memory bytes`] = sample.memoryBytes;
  }
  return values;
}

/** The gateway over the traffic window: gauges, counter deltas, histogram quantiles, statements. */
export function summarizeScrapes(
  all: readonly ScrapePoint[],
  failures: number,
  window: Window,
  queries: ReadonlyMap<string, string> = new Map(),
): ScrapeSummary {
  const points = bracket(all, window);
  const inside = all.filter(
    (point) => point.at >= window.from && point.at <= window.to,
  );
  const first = points[0];
  const last = points[points.length - 1];
  const spanned = first && last && first !== last;
  const seconds = spanned ? (last.at - first.at) / 1000 : 1;
  return {
    points: points.length,
    failures,
    gauges: seriesOf(points, inside, (point) => point.gauges),
    postgres: seriesOf(points, inside, (point) => point.postgres),
    containers: seriesOf(points, inside, containerValues),
    counters: spanned ? rates(first.counters, last.counters, seconds) : {},
    frames: spanned ? rates(first.frames, last.frames, seconds) : {},
    histograms: spanned ? histograms(first, last) : {},
    statements:
      spanned && first.statements && last.statements
        ? summarizeStatements(first.statements, last.statements, queries)
        : undefined,
  };
}

/** The resources the soak SLO requires flat. */
const SOAK_GAUGES = [
  "process_resident_memory_bytes",
  "nodejs_heap_size_used_bytes",
  "nodejs_eventloop_lag_p99_seconds",
  "process_open_fds",
  "kithwire_listener_topics",
];

/** Soak SLO input: the largest relative drift among RSS, heap, event-loop lag, fds, LISTENs and Postgres connections. */
export function largestDrift(summary: ScrapeSummary): number | undefined {
  const series = [
    ...SOAK_GAUGES.map((name) => summary.gauges[name]),
    summary.postgres["total"],
  ];
  const drifts = series.flatMap((each) =>
    each?.drift === undefined ? [] : [Math.abs(each.drift)],
  );
  return drifts.length === 0 ? undefined : Math.max(...drifts);
}
