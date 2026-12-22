import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import type { DriverConfig } from "../driver/context";
import { readFixture } from "../fixture";
import { summarizeScrapes } from "../metrics/scrape-summary";
import { Scraper } from "../metrics/scraper";
import {
  fixtureSummary,
  harnessCommit,
  postgresSettings,
} from "../report/environment";
import { renderMarkdown } from "../report/markdown";
import { buildResult, type RunResult } from "../report/results";
import { LimitError, RunSession } from "../run/session";
import { SCENARIO_RUNNERS } from "../scenarios";
import type { ScenarioOutcome } from "../scenarios/types";
import { parseRunOptions, SCENARIOS } from "./run-options";

const USERS_PER_WORKER = 500;
const EXIT_LIMITS = 2;
/** Entries are judged this long after they were sent at the earliest, so a delivery backlog shows as latency, not loss. */
const JUDGE_AFTER_MIN_MS = 120_000;

const options = parseRunOptions(process.argv.slice(2), process.env);
const startedAt = Date.now();
const fixture = readFixture(options.fixturePath, startedAt);
const scenario = SCENARIO_RUNNERS[options.scenario];
const candidates = scenario.participants?.(fixture, options) ?? fixture.users;
const participants = candidates.slice(0, options.maxUsers ?? candidates.length);
const httpUrl = options.gatewayUrl ?? fixture.gatewayUrl;
const config: DriverConfig = {
  wsUrl: `${httpUrl.replace(/^http/, "ws")}/ws`,
  httpUrl,
  runId: randomBytes(4).toString("hex"),
  ackTimeoutMs: options.ackTimeoutMs,
  connectTimeoutMs: options.connectTimeoutMs,
  contentBytes: options.contentBytes,
  syncTimeoutMs: options.syncTimeoutMs,
  recoveryTimeoutMs: options.recoveryTimeoutMs,
};
const workers =
  options.workers ??
  Math.max(
    1,
    Math.min(
      availableParallelism() - 1,
      Math.ceil(participants.length / USERS_PER_WORKER),
    ),
  );

console.log(
  `${options.scenario} ${SCENARIOS[options.scenario]}: ${participants.length} users on ${workers} workers against ${httpUrl} (run ${config.runId})`,
);
const scraper = await Scraper.create(
  httpUrl,
  options.pgUrl,
  options.containers,
);
scraper.start(options.metricsIntervalMs);
const session = new RunSession(
  fixture,
  participants,
  options.limits,
  config,
  workers,
  Math.max(JUDGE_AFTER_MIN_MS, options.drainMs + options.ackTimeoutMs),
);

let outcome: ScenarioOutcome | LimitError;
try {
  outcome = await scenario.run(session, options);
} catch (error) {
  if (!(error instanceof LimitError)) throw error;
  outcome = error;
} finally {
  await scraper.stop();
  await session.close();
}
if (outcome instanceof LimitError) {
  console.error(outcome.message);
  process.exit(EXIT_LIMITS);
}

const result: RunResult = buildResult({
  scenario: `${options.scenario} ${SCENARIOS[options.scenario]}`,
  title: scenario.title,
  startedAt,
  environment: {
    gatewayUrl: httpUrl,
    gatewayCommit: options.gatewayCommit,
    harnessCommit: harnessCommit(),
    node: process.version,
    workers,
    fixture: fixtureSummary(fixture),
    postgres: options.pgUrl ? await postgresSettings(options.pgUrl) : undefined,
  },
  session,
  outcome,
  scrapePoints: scraper.points,
  gatewayOver: (window) =>
    summarizeScrapes(
      scraper.points,
      scraper.failures.length,
      window,
      scraper.postgres?.queries,
    ),
  slos: options.slos,
});

mkdirSync(options.outDir, { recursive: true });
const stamp = result.startedAt.replace(/[:.]/g, "-");
const base = join(options.outDir, `${options.scenario}-${stamp}`);
writeFileSync(`${base}.json`, `${JSON.stringify(result, null, 2)}\n`);
writeFileSync(`${base}.md`, renderMarkdown(result));
for (const slo of result.slos)
  console.log(
    `${slo.passed ? "pass" : "FAIL"}  ${slo.description}: ${slo.actual ?? "no data"}`,
  );
for (const note of result.notes) console.log(`- ${note}`);
console.log(
  `${result.passed ? "PASS" : "FAIL"}; report ${base}.md, results ${base}.json`,
);
process.exitCode = result.passed ? 0 : 1;
