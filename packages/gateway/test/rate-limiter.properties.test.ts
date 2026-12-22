import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { GcraLimiter } from "../src/rate-limit/limiter";

const KEY = "alice";
// A wall-clock start, so the limiter's scaled arithmetic sees real magnitudes.
const START = 1_790_000_000_000;

interface Bucket {
  capacity: number;
  periodMs: number;
}
const bucket = fc.record({
  capacity: fc.oneof(
    fc.integer({ min: 1, max: 10 }),
    fc.integer({ min: 1, max: 1000 }),
  ),
  periodMs: fc.oneof(
    fc.constantFrom(1_000, 60_000),
    fc.integer({ min: 1, max: 100_000 }),
  ),
});

interface Arrival {
  at: number;
  cost: number;
}
// Bursts of requests at non-decreasing times, as one socket's frames reach
// the gateway.
const arrivals = (maxCost: number) =>
  fc
    .array(
      fc.record({
        gap: fc.oneof(
          fc.integer({ min: 0, max: 50 }),
          fc.integer({ min: 0, max: 5_000 }),
          fc.integer({ min: 0, max: 100_000 }),
        ),
        size: fc.integer({ min: 1, max: 12 }),
        cost: fc.oneof(fc.constant(1), fc.integer({ min: 1, max: maxCost })),
      }),
      { maxLength: 40 },
    )
    .map((bursts) => {
      let at = START;
      return bursts.flatMap(({ gap, size, cost }) => {
        at += gap;
        return Array.from({ length: size }, () => ({ at, cost }));
      });
    });

const admitted = (
  { capacity, periodMs }: Bucket,
  requests: ReadonlyArray<Arrival>,
) => {
  const limiter = new GcraLimiter(capacity, periodMs);
  return requests.filter(({ at, cost }) => limiter.allow(KEY, at, cost));
};

// The pacing both native SDKs apply before sending (SlidingWindow in
// packages/ios/Sources/KithwireChat/Protocol.swift and
// packages/android/.../Protocol.kt): at most `capacity` sends in any trailing
// period.
const slidingWindowPaced = (
  { capacity, periodMs }: Bucket,
  times: ReadonlyArray<number>,
) => {
  const sent: number[] = [];
  for (const at of times) {
    const recent = sent.filter((t) => at - t < periodMs);
    if (recent.length < capacity) sent.push(at);
  }
  return sent;
};

describe("GcraLimiter properties", () => {
  it(
    "admits a steady rate at the limit, of any cost, under jitter up to the burst tolerance",
    () => {
      fc.assert(
        fc.property(
          bucket,
          fc.integer({ min: 1, max: 1000 }),
          fc.array(fc.double({ min: 0, max: 1, noNaN: true }), {
            minLength: 1,
            maxLength: 200,
          }),
          ({ capacity, periodMs }, costSeed, jitter) => {
            const cost = 1 + (costSeed % capacity);
            const interval = (cost * periodMs) / capacity;
            // Delay each request by up to what the bucket absorbs: one period
            // less the request's own share, less the millisecond a request
            // can lose to the clock's rounding (which alone may exceed it).
            fc.pre(periodMs - interval >= 1);
            const maxDelay = Math.floor(periodMs - interval) - 1;
            let at = START;
            const requests = jitter.map((fraction, i) => {
              const due = START + Math.ceil(i * interval);
              at = Math.max(at, due + Math.floor(fraction * maxDelay));
              return { at, cost };
            });
            expect(admitted({ capacity, periodMs }, requests)).toEqual(
              requests,
            );
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "never admits more than capacity + rate × t over any interval t",
    () => {
      fc.assert(
        fc.property(bucket, arrivals(20), (limits, requests) => {
          const passed = admitted(limits, requests);
          for (const [i, first] of passed.entries()) {
            let units = 0;
            for (const last of passed.slice(i)) {
              units += last.cost;
              // units ≤ capacity + (t / period) × capacity, without division.
              expect(units * limits.periodMs).toBeLessThanOrEqual(
                limits.capacity * (limits.periodMs + last.at - first.at),
              );
            }
          }
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "admits exactly capacity units in a burst after a full period idle, whatever came before",
    () => {
      fc.assert(
        fc.property(
          bucket,
          arrivals(20),
          fc.integer({ min: 1, max: 20 }),
          fc.integer({ min: 0, max: 100_000 }),
          (limits, history, cost, extraIdle) => {
            const limiter = new GcraLimiter(limits.capacity, limits.periodMs);
            for (const { at, cost: spent } of history)
              limiter.allow(KEY, at, spent);
            const burstAt =
              (history.at(-1)?.at ?? START) + limits.periodMs + extraIdle;
            let units = 0;
            for (let i = 0; i < limits.capacity + 2; i++)
              if (limiter.allow(KEY, burstAt, cost)) units += cost;
            expect(units).toBe(Math.floor(limits.capacity / cost) * cost);
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "admits for a key with a multiplier exactly what a bucket that many times larger admits",
    () => {
      fc.assert(
        fc.property(
          bucket,
          fc.integer({ min: 1, max: 100 }),
          arrivals(20),
          (limits, multiplier, requests) => {
            const scaled = new GcraLimiter(limits.capacity, limits.periodMs);
            const larger = new GcraLimiter(
              limits.capacity * multiplier,
              limits.periodMs,
            );
            for (const { at, cost } of requests)
              expect(scaled.allow(KEY, at, cost, multiplier)).toBe(
                larger.allow(KEY, at, cost),
              );
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "keeps the units a key has spent when its multiplier changes",
    () => {
      fc.assert(
        fc.property(
          bucket,
          fc.array(
            fc.record({
              multiplier: fc.integer({ min: 1, max: 100 }),
              cost: fc.integer({ min: 1, max: 20 }),
            }),
            { maxLength: 60 },
          ),
          (limits, checks) => {
            // At one instant nothing refills: a check is admitted exactly
            // when every unit spent so far plus its cost fits in the bucket
            // of its own multiplier.
            const limiter = new GcraLimiter(limits.capacity, limits.periodMs);
            let spent = 0;
            for (const { multiplier, cost } of checks) {
              const allowed = limiter.allow(KEY, START, cost, multiplier);
              const fits = spent + cost <= limits.capacity * multiplier;
              expect(allowed).toBe(fits);
              if (allowed) spent += cost;
            }
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "admits every send a native SDK's sliding-window pacing lets through",
    () => {
      fc.assert(
        fc.property(bucket, arrivals(1), (limits, requests) => {
          const paced = slidingWindowPaced(
            limits,
            requests.map(({ at }) => at),
          );
          const limiter = new GcraLimiter(limits.capacity, limits.periodMs);
          expect(paced.filter((at) => !limiter.allow(KEY, at))).toEqual([]);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});

describe("GcraLimiter", () => {
  it(
    "admits an idle key its whole largest bucket after a year of gateway uptime",
    () => {
      // 100,000 a second times the largest multiplier: precision must not
      // depend on how long ago the limiter's first check was.
      const capacity = 100_000;
      const multiplier = 100;
      const limiter = new GcraLimiter(capacity, 1_000);
      expect(limiter.allow("first", START)).toBe(true);
      const yearLater = START + 365 * 24 * 60 * 60 * 1_000;
      const admitted = (at: number) => {
        let units = 0;
        while (limiter.allow(KEY, at, 1, multiplier)) units++;
        return units;
      };
      expect(admitted(yearLater)).toBe(capacity * multiplier);
      // And then refills exactly: a millisecond's worth.
      expect(admitted(yearLater + 1)).toBe((capacity * multiplier) / 1_000);
    },
    fuzzTimeout(),
  );

  it("refills one unit per period ÷ capacity, and a refused request takes nothing", () => {
    const limiter = new GcraLimiter(2, 1_000);
    expect(limiter.allow(KEY, START)).toBe(true);
    expect(limiter.allow(KEY, START)).toBe(true);
    for (let t = 0; t < 500; t += 50)
      expect(limiter.allow(KEY, START + t)).toBe(false);
    expect(limiter.allow(KEY, START + 500)).toBe(true);
    expect(limiter.allow(KEY, START + 500)).toBe(false);
  });

  it("lets bursts either side of a period edge through only as fast as it refills", () => {
    // The fixed window this replaced admitted all ten: four at its end, five
    // in the next window a millisecond later.
    const limiter = new GcraLimiter(5, 1_000);
    const burst = (at: number, size: number) =>
      Array.from({ length: size }, () => limiter.allow(KEY, at)).filter(Boolean)
        .length;
    expect(burst(START, 1)).toBe(1);
    expect(burst(START + 999, 4) + burst(START + 1_000, 5)).toBe(5);
  });

  it("refuses a cost larger than the capacity, and keeps the bucket for the next request", () => {
    const limiter = new GcraLimiter(10, 60_000);
    expect(limiter.allow(KEY, START, 11)).toBe(false);
    expect(limiter.allow(KEY, START, 10)).toBe(true);
  });

  it("keeps each key's bucket separate", () => {
    const limiter = new GcraLimiter(1, 1_000);
    expect(limiter.allow("alice", START)).toBe(true);
    expect(limiter.allow("alice", START)).toBe(false);
    expect(limiter.allow("bob", START)).toBe(true);
  });

  it("forgets keys whose bucket has refilled, so idle keys do not grow memory", () => {
    const limiter = new GcraLimiter(5, 1_000);
    for (let i = 0; i < 999; i++) limiter.allow(`user-${i}`, START);
    expect(limiter.trackedKeys).toBe(999);
    // The 1000th check sweeps: every earlier bucket is full again by then.
    limiter.allow("late", START + 1_000);
    expect(limiter.trackedKeys).toBe(1);
  });
});
