import type { ScrapeSummary } from "../metrics/scrape-summary";
import type { RunResult } from "./results";
import { table } from "./table";

const MESSAGES = "kithwire_messages_sent_total";
const DB_QUERY = "kithwire_db_query_seconds";

/** Gateway CPU in cores, from process_cpu_seconds_total. */
const cpuCores = (g: ScrapeSummary) =>
  g.counters["process_cpu_seconds_total"]?.perSec;
const lagMaxMs = (g: ScrapeSummary) => {
  const lag = g.gauges["nodejs_eventloop_lag_p99_seconds"];
  return lag === undefined ? undefined : lag.max * 1000;
};
/** Share of wall time the gateway spent in garbage collection. */
const gcShare = (g: ScrapeSummary) => {
  const gc = g.histograms["nodejs_gc_duration_seconds"];
  const cpu = g.counters["process_cpu_seconds_total"];
  if (!gc || !cpu || cpu.perSec === 0) return undefined;
  return (gc.count * gc.meanMs) / 1000 / (cpu.delta / cpu.perSec);
};
const containerCpu = (g: ScrapeSummary, suffix: string) =>
  Object.entries(g.containers).find(([name]) =>
    name.endsWith(`${suffix} cpu cores`),
  )?.[1].mean;

function series(g: ScrapeSummary): string {
  const all = {
    ...g.gauges,
    ...g.containers,
    ...Object.fromEntries(
      Object.entries(g.postgres).map(([k, v]) => [`pg ${k}`, v]),
    ),
  };
  return table(
    ["gauge", "first", "last", "min", "max", "mean", "drift"],
    Object.entries(all).map(([name, s]) => [
      name,
      s.first,
      s.last,
      s.min,
      s.max,
      s.mean,
      s.drift,
    ]),
  );
}

function statements(g: ScrapeSummary): string {
  const s = g.statements;
  if (!s)
    return "pg_stat_statements not sampled (needs --pg-url and the extension).";
  const messages = g.counters[MESSAGES]?.delta ?? 0;
  const db = g.histograms[DB_QUERY];
  return [
    `${s.calls} statements, ${s.totalMs.toFixed(0)} ms execution` +
      (messages > 0
        ? `; ${(s.calls / messages).toFixed(1)} statements and ${(s.totalMs / messages).toFixed(2)} ms per stored message`
        : "") +
      (db
        ? `; repository calls (incl. pool wait) mean ${db.meanMs.toFixed(2)} ms vs statement mean ${(s.totalMs / s.calls).toFixed(2)} ms`
        : ""),
    table(
      ["statement", "calls", "total ms", "mean ms", "rows"],
      s.top.map((row) => [
        `\`${row.query.replaceAll("|", "\\|")}\``,
        row.calls,
        row.totalMs,
        row.meanMs,
        row.rows,
      ]),
    ),
  ].join("\n\n");
}

export function gatewaySection(g: ScrapeSummary): string {
  return [
    `${g.points} scrapes, ${g.failures} failed; gateway CPU ${cpuCores(g)?.toFixed(2) ?? "–"} cores, event-loop lag p99 peak ${lagMaxMs(g)?.toFixed(1) ?? "–"} ms, GC ${((gcShare(g) ?? Number.NaN) * 100).toFixed(1)} % of wall time`,
    series(g),
    table(
      ["histogram", "count", "mean ms", "p50 ms", "p99 ms"],
      Object.entries(g.histograms).map(([name, h]) => [
        name,
        h.count,
        h.meanMs,
        h.p50Ms,
        h.p99Ms,
      ]),
    ),
    table(
      ["counter", "delta", "per second"],
      Object.entries(g.counters).map(([name, c]) => [name, c.delta, c.perSec]),
    ),
    table(
      ["frames (type/result)", "delta", "per second"],
      Object.entries(g.frames).map(([name, c]) => [name, c.delta, c.perSec]),
    ),
    statements(g),
  ].join("\n\n");
}

const failed = (step: NonNullable<RunResult["steps"]>[number]) =>
  step.passed
    ? "pass"
    : `FAIL (${step.slos
        .filter((s) => !s.passed)
        .map((s) => s.name)
        .join(", ")})`;

export function stepsSection(result: RunResult): string {
  return table(
    [
      "msg/user/min",
      "acked msg/s",
      "ack p99",
      "delivery p99",
      "lost",
      "error rate",
      "gw CPU cores",
      "lag p99 peak ms",
      "GC %",
      "repo call mean ms",
      "pg CPU cores",
      "stmt/msg",
      "result",
    ],
    (result.steps ?? []).map((step) => {
      const g = step.gateway;
      const messages = g.counters[MESSAGES]?.delta;
      return [
        step.ratePerMin,
        step.ackedPerSec,
        step.observed.ack,
        step.observed.delivery,
        step.observed.lost,
        step.observed.errorRate,
        cpuCores(g),
        lagMaxMs(g),
        (gcShare(g) ?? Number.NaN) * 100,
        g.histograms[DB_QUERY]?.meanMs,
        containerCpu(g, "pg"),
        g.statements && messages ? g.statements.calls / messages : undefined,
        failed(step),
      ];
    }),
  );
}
