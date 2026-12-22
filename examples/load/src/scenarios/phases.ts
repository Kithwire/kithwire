import type { RunOptions } from "../cli/run-options";
import { delay } from "../concurrency";
import type { TrafficPlan } from "../plan";
import type { RunSession } from "../run/session";

const seconds = (ms: number) => (ms / 1000).toFixed(1);

/** Connects every participant within the spread; fails when nobody could connect. */
export async function connectAll(
  session: RunSession,
  options: RunOptions,
  notes: string[],
): Promise<void> {
  const started = Date.now();
  const connected = await session.connect(options.spreadMs);
  notes.push(
    `${connected} of ${session.participants.length} users connected in ${seconds(Date.now() - started)} s`,
  );
  if (connected === 0)
    throw new Error(
      "No user connected: check the gateway URL and that the fixture's sessions are valid",
    );
}

/** Runs a plan for `durationMs`, then stops it and waits for the outstanding acks. */
export async function sustain(
  session: RunSession,
  plan: TrafficPlan,
  durationMs: number,
): Promise<{ from: number; to: number }> {
  await session.start(plan);
  const from = Date.now();
  await delay(durationMs);
  await session.stop();
  return { from, to: Date.now() };
}

/** Waits for the deliveries still under way, judges every send so far, then gathers the workers' stats. */
export async function finish(
  session: RunSession,
  options: RunOptions,
  notes: string[],
): Promise<void> {
  const outstanding = await session.drain(options.drainMs);
  if (outstanding > 0)
    notes.push(
      `${outstanding} sends still lacked an expected delivery once none had arrived for ${seconds(options.drainMs)} s`,
    );
  await session.collect();
  session.ledger.settleAll();
}
