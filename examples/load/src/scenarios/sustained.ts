import type { RunOptions } from "../cli/run-options";
import { delay } from "../concurrency";
import { mergePlans, type TrafficPlan } from "../plan";
import { readerPlan, steadyPlan, streamPlan } from "../run/plans";
import type { RunSession } from "../run/session";
import type { SloName } from "../slo";
import { connectAll, finish, sustain } from "./phases";
import { type Scenario, TRAFFIC_SLOS } from "./types";

/** Connect, run one plan for --duration, drain: the shape S2, S4, S6 and S9 share. */
function sustained(
  title: string,
  planOf: (session: RunSession, options: RunOptions) => TrafficPlan,
  applicable: readonly SloName[] = TRAFFIC_SLOS,
): Scenario {
  return {
    title,
    async run(session, options) {
      const notes: string[] = [];
      await connectAll(session, options, notes);
      const window = await sustain(
        session,
        planOf(session, options),
        options.durationMs,
      );
      await finish(session, options, notes);
      return { applicable, notes, window };
    },
  };
}

export const connectStorm: Scenario = {
  title:
    "S1 connect storm: every user connects within --spread, then holds for --duration",
  async run(session, options) {
    const notes: string[] = [];
    const from = Date.now();
    await connectAll(session, options, notes);
    await delay(options.durationMs);
    await session.collect();
    return {
      applicable: ["connect", "errorRate"],
      notes,
      window: { from, to: Date.now() },
    };
  },
};

export const steady = sustained(
  "S2 steady conversations: every human sends --rate messages/min over its channels",
  (session, options) => steadyPlan(session, options),
);

export const agentStreams = sustained(
  "S4 Agent Streams: Agents stream text snapshots back to back, each ending in its final Message",
  (session, options) => streamPlan(session, options),
);

export const readPath = sustained(
  "S6 read path: REST history paging and search under S2 write load",
  (session, options) =>
    mergePlans(steadyPlan(session, options), readerPlan(session, options)),
);

export const soak = sustained(
  "S9 soak: S2 + S4 for --duration; resources must stay flat",
  (session, options) =>
    mergePlans(steadyPlan(session, options), streamPlan(session, options)),
  [...TRAFFIC_SLOS, "drift"],
);
