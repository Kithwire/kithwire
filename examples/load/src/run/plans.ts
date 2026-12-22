import type { RunOptions } from "../cli/run-options";
import type { UserRole } from "../fixture";
import { addDemand, type Demand, emptyDemand } from "../limits";
import { EMPTY_PLAN, type SenderPlan, type TrafficPlan } from "../plan";
import type { RunSession } from "./session";

/** Connected users of a role that belong to at least one channel. */
export function activeUsers(session: RunSession, role: UserRole): string[] {
  return session.participants
    .filter(
      (user) =>
        user.role === role &&
        session.connected.has(user.id) &&
        session.channelsOf(user.id).length > 0,
    )
    .map((user) => user.id);
}

/** Every connected human sends `ratePerMin` over its channels; Agents send `agentRatePerMin` when it is set. */
export function steadyPlan(
  session: RunSession,
  options: RunOptions,
  ratePerMin = options.ratePerMin,
): TrafficPlan {
  const sender = (userId: string, perMin: number): SenderPlan => ({
    userId,
    channels: session.channelsOf(userId),
    messagesPerMin: perMin,
    cohort: "normal",
  });
  const senders = activeUsers(session, "human").map((id) =>
    sender(id, ratePerMin),
  );
  if (options.agentRatePerMin > 0)
    for (const id of activeUsers(session, "agent"))
      senders.push(sender(id, options.agentRatePerMin));
  return { ...EMPTY_PLAN, senders };
}

export function streamPlan(
  session: RunSession,
  options: RunOptions,
): TrafficPlan {
  const agents = activeUsers(session, "agent");
  if (agents.length === 0)
    throw new Error(
      "Agent Streams need Agents: provision with --channel-shape pair+agent",
    );
  const { count, ...stream } = options.streams;
  const streamers = agents.slice(0, count ?? agents.length).map((userId) => ({
    userId,
    channels: session.channelsOf(userId),
    ...stream,
  }));
  return { ...EMPTY_PLAN, streamers };
}

export function readerPlan(
  session: RunSession,
  options: RunOptions,
): TrafficPlan {
  const humans = activeUsers(session, "human");
  const count =
    options.reads.readers ?? Math.max(1, Math.round(humans.length / 10));
  const readers = humans.slice(0, count).map((userId) => ({
    userId,
    channels: session.channelsOf(userId),
    requestsPerSec: options.reads.requestsPerSec,
    pages: options.reads.pages,
  }));
  return { ...EMPTY_PLAN, readers };
}

/** A reconnect syncs every channel of every connected user once. */
export function syncDemand(session: RunSession): Demand {
  const demand = emptyDemand();
  for (const userId of session.connected)
    addDemand(
      demand,
      "syncChannelsPerUserPerMin",
      userId,
      session.channelsOf(userId).length,
    );
  return demand;
}
