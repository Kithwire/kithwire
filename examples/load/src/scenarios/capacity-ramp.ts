import type { RunOptions } from "../cli/run-options";
import { diffTotals } from "../accounting/totals";
import { Stats } from "../driver/stats";
import { observe } from "../report/slo-inputs";
import { steadyPlan } from "../run/plans";
import { LimitError, type RunSession } from "../run/session";
import { evaluateSlos, type SloName } from "../slo";
import { connectAll, sustain } from "./phases";
import type { Scenario, StepResult } from "./types";

const STEP_SLOS: readonly SloName[] = [
  "ack",
  "delivery",
  "lost",
  "duplicates",
  "errorRate",
];

/** One S2 step at `ratePerMin`, judged on its own stats and ledger delta. */
async function runStep(
  session: RunSession,
  options: RunOptions,
  ratePerMin: number,
): Promise<StepResult> {
  const before = session.ledger.totals();
  const stats = new Stats(Date.now);
  const window = await sustain(
    session,
    steadyPlan(session, options, ratePerMin),
    options.ramp.stepMs,
  );
  await session.drain(options.drainMs);
  session.ledger.settle(Date.now());
  await session.collect(stats);
  session.stats.merge(stats.snapshot());
  const totals = diffTotals(session.ledger.totals(), before);
  const observed = observe(stats, totals, undefined);
  const slos = evaluateSlos(observed, options.slos, STEP_SLOS);
  return {
    ratePerMin,
    window,
    ackedPerSec: totals.sends.normal.accepted / (options.ramp.stepMs / 1000),
    observed,
    slos,
    passed: slos.every((slo) => slo.passed),
  };
}

function kneeNote(steps: readonly StepResult[], stoppedByLimits: boolean) {
  const lastPassing = steps.filter((step) => step.passed).at(-1);
  const broken = steps.find((step) => !step.passed);
  if (broken)
    return `Knee: ${lastPassing ? `${lastPassing.ratePerMin} msg/user/min (${lastPassing.ackedPerSec.toFixed(1)} acked msg/s)` : "below the first step"}; ${broken.slos
      .filter((slo) => !slo.passed)
      .map((slo) => slo.name)
      .join(", ")} broke at ${broken.ratePerMin} msg/user/min`;
  return stoppedByLimits
    ? "No SLO broke before the gateway's rate limits capped the ramp; raise the limits (see above) or add users"
    : "No SLO broke within --max-steps";
}

export const capacityRamp: Scenario = {
  title:
    "S8 capacity ramp: S2 stepped from --start-rate by --step-rate every --step-duration until an SLO breaks",
  async run(session, options) {
    const notes: string[] = [];
    await connectAll(session, options, notes);
    const steps: StepResult[] = [];
    const from = Date.now();
    let stoppedByLimits = false;
    for (let index = 0; index < options.ramp.maxSteps; index++) {
      const rate = options.ramp.startRate + index * options.ramp.stepRate;
      try {
        const step = await runStep(session, options, rate);
        steps.push(step);
        if (!step.passed) break;
      } catch (error) {
        if (!(error instanceof LimitError) || index === 0) throw error;
        notes.push(`Step at ${rate} msg/user/min: ${error.message}`);
        stoppedByLimits = true;
        break;
      }
    }
    notes.push(kneeNote(steps, stoppedByLimits));
    return {
      applicable: [],
      notes,
      window: { from, to: Date.now() },
      steps,
      verdict: steps[0]?.passed ?? false,
    };
  },
};
