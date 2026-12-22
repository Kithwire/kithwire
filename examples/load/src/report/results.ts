import type { ScrapePoint } from "../metrics/scraper";
import type { LedgerTotals } from "../accounting/totals";
import type { HistogramName } from "../driver/stats";
import type { Limits, LimitName } from "../limits";
import type { CounterSnapshot } from "../metrics/counters";
import type { LatencySummary } from "../metrics/histogram";
import { largestDrift, type ScrapeSummary } from "../metrics/scrape-summary";
import type {
  ThroughputSeries,
  ThroughputSummary,
} from "../metrics/throughput";
import type { RunSession } from "../run/session";
import type { ScenarioOutcome, StepResult } from "../scenarios/types";
import { evaluateSlos, type SloResult, type SloThresholds } from "../slo";
import type { Environment } from "./environment";
import { type ErrorRate, errorRate, observe } from "./slo-inputs";

export interface RunResult {
  scenario: string;
  title: string;
  runId: string;
  startedAt: string;
  finishedAt: string;
  environment: Environment;
  plan: {
    participants: number;
    connected: number;
    limits: Limits;
    peakDemand: Array<Record<LimitName, number>>;
  };
  latency: Partial<Record<HistogramName, LatencySummary>>;
  throughput: Partial<Record<ThroughputSeries, ThroughputSummary>>;
  ledger: LedgerTotals;
  errors: ErrorRate;
  counters: CounterSnapshot;
  gateway: ScrapeSummary;
  postgresTimeline: Array<
    Pick<ScrapePoint, "at" | "postgres" | "postgresWaits">
  >;
  steps: Array<StepResult & { gateway: ScrapeSummary }> | undefined;
  notes: string[];
  slos: SloResult[];
  passed: boolean;
}

export interface ResultInput {
  scenario: string;
  title: string;
  startedAt: number;
  environment: Environment;
  session: RunSession;
  outcome: ScenarioOutcome;
  /** The gateway's scrapes summarized over a window. */
  scrapePoints?: readonly ScrapePoint[];
  gatewayOver: (window: { from: number; to: number }) => ScrapeSummary;
  slos: SloThresholds;
}

/** What the ledger and the error count say about the run's validity. */
function accountingNotes(ledger: LedgerTotals, errors: ErrorRate): string[] {
  const { message, stream } = ledger.deliveries;
  const notes: string[] = [];
  if (message.unexpectedRecipients + stream.unexpectedRecipients > 0)
    notes.push(
      "Deliveries reached users the run did not expect (not connected or not members): see ledger.unexpectedRecipients",
    );
  if (message.undeliverable + stream.undeliverable > 0)
    notes.push(
      `${message.undeliverable} message and ${stream.undeliverable} Stream deliveries were undeliverable: message recipients were offline at judgment; Stream recipients were offline at send or disconnected before judgment, even if they reconnected (see errors.close.* and reconnect.*). Messages stay stored for the recipient's next sync`,
    );
  if (errors.rateLimited > 0)
    notes.push(
      `INVALID: ${errors.rateLimited} normal-traffic 4029s. The gateway's limits are lower than --limits says, or a run less than a minute ago drained the same users' buckets; the latencies do not describe the gateway at this load`,
    );
  return notes;
}

export function buildResult(input: ResultInput): RunResult {
  const { session, outcome } = input;
  const gateway = input.gatewayOver(outcome.window);
  session.ledger.settleAll();
  const ledger = session.ledger.totals();
  const slos = evaluateSlos(
    observe(session.stats, ledger, largestDrift(gateway)),
    input.slos,
    outcome.applicable,
  );
  const errors = errorRate(ledger, session.stats);
  const notes = [...outcome.notes, ...accountingNotes(ledger, errors)];
  return {
    scenario: input.scenario,
    title: input.title,
    runId: session.config.runId,
    startedAt: new Date(input.startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    environment: input.environment,
    plan: {
      participants: session.participants.length,
      connected: session.connected.size,
      limits: session.limits,
      peakDemand: session.demands,
    },
    latency: session.stats.summaries(),
    throughput: session.stats.throughput.summarize(
      outcome.window.from,
      outcome.window.to,
    ),
    ledger,
    errors,
    counters: session.stats.counters.snapshot(),
    gateway,
    postgresTimeline: (input.scrapePoints ?? []).map(
      ({ at, postgres, postgresWaits }) => ({ at, postgres, postgresWaits }),
    ),
    steps: outcome.steps?.map((step) => ({
      ...step,
      gateway: input.gatewayOver(step.window),
    })),
    notes,
    slos,
    passed:
      errors.rateLimited === 0 &&
      (outcome.verdict ?? slos.every((slo) => slo.passed)),
  };
}
