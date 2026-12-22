import { LIMIT_ENV, type LimitName } from "../limits";
import { gatewaySection, stepsSection } from "./gateway-markdown";
import type { RunResult } from "./results";
import { type Cell, format, table } from "./table";

const section = (title: string, body: string) => `## ${title}\n\n${body}\n`;

function environment(result: RunResult): string {
  const { environment: env } = result;
  const rows: Cell[][] = [
    ["Gateway", env.gatewayUrl],
    ["Gateway commit", env.gatewayCommit],
    ["Harness commit", env.harnessCommit],
    ["Node / workers", `${env.node} / ${env.workers}`],
    [
      "Fixture",
      `${env.fixture.users} users, ${env.fixture.channels} ${JSON.stringify(env.fixture.shape)} channels (${env.fixture.mode}, ${env.fixture.applicationId})`,
    ],
    ["Connected", `${result.plan.connected} of ${result.plan.participants}`],
    ...Object.entries(env.postgres ?? {}).map(([name, value]) => [
      `postgres ${name}`,
      value,
    ]),
  ];
  return table(["", ""], rows);
}

function slos(result: RunResult): string {
  if (result.slos.length === 0) return "Judged per step below.";
  return table(
    ["SLO", "Actual", "Result"],
    result.slos.map((slo) => [
      slo.description,
      slo.actual,
      slo.passed
        ? "pass"
        : slo.actual === undefined
          ? "FAIL (no data)"
          : "FAIL",
    ]),
  );
}

function latency(result: RunResult): string {
  return table(
    ["ms", "count", "p50", "p90", "p95", "p99", "p99.9", "max", "mean"],
    Object.entries(result.latency).map(([name, s]) => [
      name,
      s.count,
      s.p50Ms,
      s.p90Ms,
      s.p95Ms,
      s.p99Ms,
      s.p999Ms,
      s.maxMs,
      s.meanMs,
    ]),
  );
}

function throughput(result: RunResult): string {
  return table(
    ["per second", "mean", "peak", "total"],
    Object.entries(result.throughput).map(([name, s]) => [
      name,
      s.meanPerSec,
      s.peakPerSec,
      s.total,
    ]),
  );
}

function accounting(result: RunResult): string {
  const { sends, deliveries } = result.ledger;
  const sendRows = Object.entries(sends).map(([cohort, s]) => [
    cohort,
    s.sent,
    s.accepted,
    JSON.stringify(s.rejected),
    s.timedOut,
  ]);
  const deliveryRows = Object.entries(deliveries).map(([kind, d]) => [
    kind,
    d.expected,
    d.delivered,
    d.recoveredBySync,
    d.duplicates,
    d.lost,
    d.coalesced,
    d.reordered,
    d.undeliverable,
    d.unexpectedRecipients,
    d.late,
    d.orphans,
  ]);
  return [
    table(["sends", "sent", "accepted", "rejected", "timed out"], sendRows),
    table(
      [
        "deliveries",
        "expected",
        "delivered",
        "by sync",
        "duplicates",
        "lost",
        "coalesced",
        "reordered",
        "undeliverable",
        "unexpected",
        "late",
        "orphans",
      ],
      deliveryRows,
    ),
  ].join("\n\n");
}

function errors(result: RunResult): string {
  const { errors: e, counters } = result;
  const rows = Object.entries(counters).map(([name, count]) => [name, count]);
  return [
    `Error rate excl. 4029: ${e.errors} / ${e.attempts} = ${format(e.rate)}; normal-traffic 4029s: ${e.rateLimited}`,
    table(["counter", "count"], rows),
  ].join("\n\n");
}

function limits(result: RunResult): string {
  const names = Object.keys(result.plan.limits) as LimitName[];
  return table(
    ["limit", "gateway", "plan peak", "env"],
    names.map((name) => [
      name,
      result.plan.limits[name],
      result.plan.peakDemand
        .map((demand) => demand[name])
        .reduce((max, value) => Math.max(max, value), 0),
      LIMIT_ENV[name],
    ]),
  );
}

export function renderMarkdown(result: RunResult): string {
  const parts = [
    `# Load report ${result.scenario}: ${result.passed ? "PASS" : "FAIL"}\n\n${result.title}\n\nRun ${result.runId}, ${result.startedAt} → ${result.finishedAt}\n`,
    section("Environment", environment(result)),
    section("SLOs", slos(result)),
    ...(result.steps ? [section("Ramp steps", stepsSection(result))] : []),
    section("Latency", latency(result)),
    section("Throughput (traffic window)", throughput(result)),
    section("Delivery accounting", accounting(result)),
    section("Errors", errors(result)),
    section("Plan against the gateway limits", limits(result)),
    section(
      "Gateway metrics (/metrics every scrape interval)",
      gatewaySection(result.gateway),
    ),
    section("Notes", result.notes.map((note) => `- ${note}`).join("\n")),
  ];
  return parts.join("\n");
}
