export interface Limits {
  messagesPerUserPerMin: number;
  messagesPerChannelPerMin: number;
  streamFramesPerUserPerSec: number;
  syncChannelsPerUserPerMin: number;
  searchesPerUserPerMin: number;
  connectionsPerUser: number;
}
export type LimitName = keyof Limits;

/** The gateway's production defaults (packages/gateway/src/config.ts CONFIG_DEFAULTS). */
export const DEFAULT_LIMITS: Limits = {
  messagesPerUserPerMin: 30,
  messagesPerChannelPerMin: 60,
  streamFramesPerUserPerSec: 10,
  syncChannelsPerUserPerMin: 1000,
  searchesPerUserPerMin: 30,
  connectionsPerUser: 5,
};

export const LIMIT_ENV: Record<LimitName, string> = {
  messagesPerUserPerMin: "RATE_LIMIT_MESSAGES_PER_USER_PER_MIN",
  messagesPerChannelPerMin: "RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN",
  streamFramesPerUserPerSec: "RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC",
  syncChannelsPerUserPerMin: "RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN",
  searchesPerUserPerMin: "RATE_LIMIT_SEARCHES_PER_USER_PER_MIN",
  connectionsPerUser: "WS_MAX_CONNECTIONS_PER_USER",
};

const LIMIT_FLAGS: Record<string, LimitName> = {
  user: "messagesPerUserPerMin",
  channel: "messagesPerChannelPerMin",
  stream: "streamFramesPerUserPerSec",
  sync: "syncChannelsPerUserPerMin",
  search: "searchesPerUserPerMin",
  connections: "connectionsPerUser",
};

/** Timer and network jitter can delay a send by up to this fraction of a window. */
export const WINDOW_JITTER = 0.1;

/**
 * The highest steady rate (per window) that cannot trip `limit`. The gateway's
 * limiters are GCRA buckets of `limit` refilled once per window
 * (packages/gateway/src/rate-limit/limiter.ts): sends evenly spaced at the
 * limit pass as long as jitter moves them by less than the bucket's burst
 * tolerance, (limit − 1) / limit of a window. Only a limit of 1 has less
 * tolerance than WINDOW_JITTER; there one send's delay must fit in the gap.
 */
export const safeRate = (limit: number) =>
  WINDOW_JITTER <= 1 - 1 / limit ? limit : 1 / (2 / limit - 1 + WINDOW_JITTER);

function positiveLimit(raw: string | undefined, source: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0)
    throw new Error(`${source} must be a positive number (got ${raw})`);
  return value;
}

/**
 * The limits the gateway runs with: its defaults, then the same env vars the
 * gateway reads (so one env file configures both), then `--limits
 * user=30,channel=60,stream=10,sync=1000,search=30,connections=5`.
 */
export function parseLimits(
  text: string | undefined,
  env: Readonly<Record<string, string | undefined>> = {},
): Limits {
  const limits = { ...DEFAULT_LIMITS };
  for (const name of Object.keys(LIMIT_ENV) as LimitName[]) {
    const raw = env[LIMIT_ENV[name]];
    if (raw !== undefined) limits[name] = positiveLimit(raw, LIMIT_ENV[name]);
  }
  if (!text) return limits;
  for (const pair of text.split(",")) {
    const [flag, raw] = pair.split("=");
    const name = LIMIT_FLAGS[flag?.trim() ?? ""];
    if (!name)
      throw new Error(
        `Invalid --limits entry "${pair}"; expected ${Object.keys(LIMIT_FLAGS).join("|")}=<positive number>`,
      );
    limits[name] = positiveLimit(raw, `--limits ${flag}`);
  }
  return limits;
}

/** What a traffic plan asks of the gateway's limits, by user and by channel. */
export type Demand = Record<LimitName, Map<string, number>>;

export interface LimitViolation {
  limit: LimitName;
  key: string;
  demand: number;
  allowed: number;
}

export function emptyDemand(): Demand {
  const demand = {} as Demand;
  for (const name of Object.keys(DEFAULT_LIMITS) as LimitName[])
    demand[name] = new Map();
  return demand;
}

export function addDemand(
  demand: Demand,
  limit: LimitName,
  key: string,
  amount: number,
): void {
  demand[limit].set(key, (demand[limit].get(key) ?? 0) + amount);
}

/** The worst offender per limit; rates must stay within safeRate of a limit, connections within the limit itself. */
export function checkFeasibility(
  demand: Demand,
  limits: Limits,
): LimitViolation[] {
  const violations: LimitViolation[] = [];
  for (const limit of Object.keys(limits) as LimitName[]) {
    const allowed =
      limit === "connectionsPerUser" ? limits[limit] : safeRate(limits[limit]);
    let worst: LimitViolation | undefined;
    for (const [key, value] of demand[limit])
      if (value > allowed && value > (worst?.demand ?? 0))
        worst = { limit, key, demand: value, allowed };
    if (worst) violations.push(worst);
  }
  return violations;
}

const round = (value: number) => Math.round(value * 100) / 100;

export function describeViolations(violations: LimitViolation[]): string {
  const lines = violations.map(
    ({ limit, key, demand, allowed }) =>
      `  ${limit}: ${key} needs ${round(demand)}, allowed ${round(allowed)} (raise ${LIMIT_ENV[limit]} on the gateway and pass --limits)`,
  );
  return [
    "The scenario would exceed the gateway's limits, so it would measure 4029s instead of latency:",
    ...lines,
    "Spread the load over more users/channels, lower the rate, or raise the limits.",
  ].join("\n");
}

/** The largest value of each limit the demand reaches, for the report. */
export function peakDemand(demand: Demand): Record<LimitName, number> {
  const peak = {} as Record<LimitName, number>;
  for (const name of Object.keys(demand) as LimitName[])
    peak[name] = round(
      [...demand[name].values()].reduce(
        (max, value) => Math.max(max, value),
        0,
      ),
    );
  return peak;
}
