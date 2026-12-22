import type { RunOptions } from "../cli/run-options";
import type { Fixture, FixtureUser } from "../fixture";
import type { RunSession } from "../run/session";
import type { Observed, SloName, SloResult } from "../slo";

export interface StepResult {
  ratePerMin: number;
  window: { from: number; to: number };
  ackedPerSec: number;
  observed: Observed;
  slos: SloResult[];
  passed: boolean;
}

export interface ScenarioOutcome {
  /** The SLOs the run as a whole is judged on. */
  applicable: readonly SloName[];
  notes: string[];
  /** When traffic ran; throughput is reported over it. */
  window: { from: number; to: number };
  steps?: StepResult[];
  /** Replaces the overall SLO verdict where the scenario judges itself (S8). */
  verdict?: boolean;
}

export interface Scenario {
  title: string;
  /** Who connects; every fixture user unless the scenario narrows it. */
  participants?(fixture: Fixture, options: RunOptions): FixtureUser[];
  run(session: RunSession, options: RunOptions): Promise<ScenarioOutcome>;
}

export const TRAFFIC_SLOS: readonly SloName[] = [
  "ack",
  "delivery",
  "connect",
  "lost",
  "duplicates",
  "errorRate",
];
