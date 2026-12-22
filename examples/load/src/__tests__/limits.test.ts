import { describe, expect, it } from "vitest";
import {
  checkFeasibility,
  DEFAULT_LIMITS,
  describeViolations,
  parseLimits,
  safeRate,
} from "../limits";
import {
  demandOf,
  EMPTY_PLAN,
  type SenderPlan,
  type StreamerPlan,
  streamFinalsPerMin,
} from "../plan";

const sender = (
  userId: string,
  channels: string[],
  messagesPerMin: number,
  cohort: SenderPlan["cohort"] = "normal",
): SenderPlan => ({ userId, channels, messagesPerMin, cohort });
const streamer = (userId: string, updatesPerSec: number): StreamerPlan => ({
  userId,
  channels: ["c1"],
  updatesPerSec,
  updatesPerStream: 18,
  snapshotBytes: { min: 10, max: 20 },
  gapMs: 1000,
});

describe("parseLimits", () => {
  it("keeps the gateway defaults for omitted keys", () => {
    expect(parseLimits(undefined)).toEqual(DEFAULT_LIMITS);
    expect(parseLimits("user=300,connections=20")).toEqual({
      ...DEFAULT_LIMITS,
      messagesPerUserPerMin: 300,
      connectionsPerUser: 20,
    });
  });

  it("reads the gateway's env vars, which --limits then overrides", () => {
    const env = {
      RATE_LIMIT_MESSAGES_PER_USER_PER_MIN: "600",
      RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN: "5000",
    };
    expect(parseLimits("user=900", env)).toEqual({
      ...DEFAULT_LIMITS,
      messagesPerUserPerMin: 900,
      syncChannelsPerUserPerMin: 5000,
    });
    expect(() =>
      parseLimits(undefined, { WS_MAX_CONNECTIONS_PER_USER: "none" }),
    ).toThrow(/WS_MAX_CONNECTIONS_PER_USER/);
  });

  it("refuses unknown keys and non-positive values", () => {
    expect(() => parseLimits("users=3")).toThrow(/--limits/);
    expect(() => parseLimits("user=0")).toThrow(/--limits/);
  });
});

describe("checkFeasibility", () => {
  it("accepts pairs where both users send within the limits", () => {
    const plan = {
      ...EMPTY_PLAN,
      senders: [sender("a", ["c1"], 20), sender("b", ["c1"], 20)],
    };
    expect(
      checkFeasibility(demandOf(plan, ["a", "b"]), DEFAULT_LIMITS),
    ).toEqual([]);
  });

  it("sums every member's share of a channel", () => {
    const plan = {
      ...EMPTY_PLAN,
      senders: ["a", "b", "c"].map((id) => sender(id, ["c1"], 21)),
    };
    const [violation] = checkFeasibility(demandOf(plan, []), DEFAULT_LIMITS);
    expect(violation).toEqual({
      limit: "messagesPerChannelPerMin",
      key: "c1",
      demand: 63,
      allowed: safeRate(60),
    });
  });

  it("splits a user's rate evenly over its channels", () => {
    const plan = {
      ...EMPTY_PLAN,
      senders: [sender("a", ["c1", "c2", "c3"], 24)],
    };
    const demand = demandOf(plan, []);
    expect(demand.messagesPerChannelPerMin.get("c2")).toBe(8);
    expect(checkFeasibility(demand, DEFAULT_LIMITS)).toEqual([]);
  });

  it("accepts a steady rate at the per-user limit, which the gateway's GCRA buckets absorb with jitter, and refuses more", () => {
    const atLimit = { ...EMPTY_PLAN, senders: [sender("a", ["c1", "c2"], 30)] };
    expect(checkFeasibility(demandOf(atLimit, []), DEFAULT_LIMITS)).toEqual([]);
    const over = { ...EMPTY_PLAN, senders: [sender("a", ["c1", "c2"], 31)] };
    expect(
      checkFeasibility(demandOf(over, []), DEFAULT_LIMITS).map((v) => v.limit),
    ).toEqual(["messagesPerUserPerMin"]);
  });

  it("keeps a limit of one below one send per window, as it has no burst tolerance", () => {
    expect(safeRate(1)).toBeLessThan(1);
    expect(safeRate(2)).toBe(2);
  });

  it("counts Stream updates per second and each Stream's final Message", () => {
    const ok = demandOf(
      { ...EMPTY_PLAN, streamers: [streamer("agent", 10)] },
      [],
    );
    expect(ok.messagesPerUserPerMin.get("agent")).toBeCloseTo(
      streamFinalsPerMin(streamer("agent", 10)),
    );
    expect(checkFeasibility(ok, DEFAULT_LIMITS)).toEqual([]);
    const tooFast = demandOf(
      { ...EMPTY_PLAN, streamers: [streamer("agent", 11)] },
      [],
    );
    expect(
      checkFeasibility(tooFast, DEFAULT_LIMITS).map((v) => v.limit),
    ).toContain("streamFramesPerUserPerSec");
  });

  it("counts every other read of a reader as a search", () => {
    const reader = (requestsPerSec: number) => ({
      ...EMPTY_PLAN,
      readers: [{ userId: "r", channels: ["c1"], requestsPerSec, pages: 1 }],
    });
    expect(checkFeasibility(demandOf(reader(1), []), DEFAULT_LIMITS)).toEqual(
      [],
    );
    expect(checkFeasibility(demandOf(reader(2), []), DEFAULT_LIMITS)).toEqual([
      { limit: "searchesPerUserPerMin", key: "r", demand: 60, allowed: 30 },
    ]);
  });

  it("exempts the noisy cohort, which floods on purpose", () => {
    const plan = {
      ...EMPTY_PLAN,
      senders: [sender("noisy", ["c1"], 300, "noisy")],
    };
    expect(checkFeasibility(demandOf(plan, []), DEFAULT_LIMITS)).toEqual([]);
  });

  it("checks connections per user against the cap itself", () => {
    const demand = demandOf(EMPTY_PLAN, ["a", "a", "a", "a", "a", "a"]);
    expect(checkFeasibility(demand, DEFAULT_LIMITS)).toEqual([
      { limit: "connectionsPerUser", key: "a", demand: 6, allowed: 5 },
    ]);
  });

  it("reports the worst offender per limit and names the env var to raise", () => {
    const plan = {
      ...EMPTY_PLAN,
      senders: [sender("a", ["c1"], 40), sender("b", ["c2"], 61)],
    };
    const violations = checkFeasibility(demandOf(plan, []), DEFAULT_LIMITS);
    expect(
      violations.find((v) => v.limit === "messagesPerUserPerMin")?.key,
    ).toBe("b");
    const message = describeViolations(violations);
    expect(message).toContain("RATE_LIMIT_MESSAGES_PER_USER_PER_MIN");
    expect(message).toContain("RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN");
  });
});
