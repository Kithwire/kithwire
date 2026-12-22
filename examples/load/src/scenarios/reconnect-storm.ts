import { delay } from "../concurrency";
import { steadyPlan, syncDemand } from "../run/plans";
import { connectAll, finish } from "./phases";
import type { Scenario } from "./types";

/** Judged on recovery without loss; ack and delivery latency through the storm are reported, not judged. */
export const reconnectStorm: Scenario = {
  title:
    "S5 reconnect storm: under S2 load every socket drops at once (client side); each reconnects within --reconnect-spread, replays unacked sends and syncs from its last seen id",
  async run(session, options) {
    const notes: string[] = [];
    await connectAll(session, options, notes);
    const dropAfterMs = options.dropAfterMs ?? options.durationMs / 2;
    if (dropAfterMs >= options.durationMs)
      throw new Error("--drop-after must be shorter than --duration");
    session.require(syncDemand(session));
    await session.start(steadyPlan(session, options));
    const from = Date.now();
    await delay(dropAfterMs);
    const droppedAt = Date.now();
    const recovered = await session.recover({
      spreadMs: options.reconnectSpreadMs,
    });
    notes.push(
      `Dropped ${session.connected.size} sockets; ${recovered} reconnected and synced in ${((Date.now() - droppedAt) / 1000).toFixed(1)} s (the "recovery" max is the slowest user)`,
    );
    await delay(Math.max(0, from + options.durationMs - Date.now()));
    await session.stop();
    const window = { from, to: Date.now() };
    await finish(session, options, notes);
    return {
      applicable: ["connect", "lost", "duplicates", "errorRate"],
      notes,
      window,
    };
  },
};
