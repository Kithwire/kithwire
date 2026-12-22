import type { RunOptions } from "../cli/run-options";
import type { TrafficPlan } from "../plan";
import { activeUsers, steadyPlan } from "../run/plans";
import type { RunSession } from "../run/session";
import { connectAll, finish, sustain } from "./phases";
import { type Scenario, TRAFFIC_SLOS } from "./types";

/**
 * Everyone else keeps S2 traffic out of the noisy channel, so every 4029 the
 * flood provokes lands on the noisy cohort, which the SLOs exclude.
 */
function noisyPlan(session: RunSession, options: RunOptions): TrafficPlan {
  const [noisy] = activeUsers(session, "human");
  const channelId = noisy ? session.channelsOf(noisy)[0] : undefined;
  if (!noisy || !channelId)
    throw new Error("S7 needs a connected human with a channel");
  const steady = steadyPlan(session, options);
  const senders = steady.senders
    .filter((sender) => sender.userId !== noisy)
    .map((sender) => ({
      ...sender,
      channels: sender.channels.filter((id) => id !== channelId),
    }))
    .filter((sender) => sender.channels.length > 0);
  senders.push({
    userId: noisy,
    channels: [channelId],
    messagesPerMin: options.noisyFactor * options.limits.messagesPerUserPerMin,
    cohort: "noisy",
  });
  return { ...steady, senders };
}

export const noisyNeighbor: Scenario = {
  title:
    "S7 noisy neighbor: one user floods one channel at --noisy-factor × the per-user limit while the rest run S2",
  async run(session, options) {
    const notes: string[] = [];
    await connectAll(session, options, notes);
    const window = await sustain(
      session,
      noisyPlan(session, options),
      options.durationMs,
    );
    await finish(session, options, notes);
    const noisy = session.ledger.totals().sends.noisy;
    notes.push(
      `Noisy cohort: ${noisy.sent} sent, ${noisy.accepted} accepted, rejected ${JSON.stringify(noisy.rejected)}, ${noisy.timedOut} timed out (latency in ack.noisy / delivery.noisy)`,
    );
    return { applicable: TRAFFIC_SLOS, notes, window };
  },
};
