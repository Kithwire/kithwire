import { addDemand, type Demand, emptyDemand } from "./limits";

/** Noisy traffic floods on purpose: it is exempt from the limit check and from the SLOs. */
export type Cohort = "normal" | "noisy";

export interface SenderPlan {
  userId: string;
  channels: string[];
  messagesPerMin: number;
  cohort: Cohort;
}

export interface StreamerPlan {
  userId: string;
  channels: string[];
  updatesPerSec: number;
  updatesPerStream: number;
  snapshotBytes: { min: number; max: number };
  gapMs: number;
}

export interface ReaderPlan {
  userId: string;
  channels: string[];
  requestsPerSec: number;
  pages: number;
}

export interface TrafficPlan {
  senders: SenderPlan[];
  streamers: StreamerPlan[];
  readers: ReaderPlan[];
}

export const EMPTY_PLAN: TrafficPlan = {
  senders: [],
  streamers: [],
  readers: [],
};

/** Each Stream ends with one durable Message (its client_msg_id is the stream_id). */
export function streamFinalsPerMin(streamer: StreamerPlan): number {
  const streamMs = (streamer.updatesPerStream / streamer.updatesPerSec) * 1000;
  return 60_000 / (streamMs + streamer.gapMs);
}

function addMessages(
  demand: Demand,
  userId: string,
  channels: string[],
  perMin: number,
): void {
  addDemand(demand, "messagesPerUserPerMin", userId, perMin);
  for (const channelId of channels)
    addDemand(
      demand,
      "messagesPerChannelPerMin",
      channelId,
      perMin / channels.length,
    );
}

/** Senders spread their rate evenly over their channels, round-robin. */
export function demandOf(
  plan: TrafficPlan,
  connectedUsers: Iterable<string>,
): Demand {
  const demand = emptyDemand();
  for (const sender of plan.senders)
    if (sender.cohort === "normal")
      addMessages(
        demand,
        sender.userId,
        sender.channels,
        sender.messagesPerMin,
      );
  for (const streamer of plan.streamers) {
    addMessages(
      demand,
      streamer.userId,
      streamer.channels,
      streamFinalsPerMin(streamer),
    );
    addDemand(
      demand,
      "streamFramesPerUserPerSec",
      streamer.userId,
      streamer.updatesPerSec,
    );
  }
  // A reader alternates history paging and search (driver/schedules.ts).
  for (const reader of plan.readers)
    addDemand(
      demand,
      "searchesPerUserPerMin",
      reader.userId,
      (reader.requestsPerSec * 60) / 2,
    );
  for (const userId of connectedUsers)
    addDemand(demand, "connectionsPerUser", userId, 1);
  return demand;
}

export function mergePlans(...plans: TrafficPlan[]): TrafficPlan {
  return {
    senders: plans.flatMap((plan) => plan.senders),
    streamers: plans.flatMap((plan) => plan.streamers),
    readers: plans.flatMap((plan) => plan.readers),
  };
}
