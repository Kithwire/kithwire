import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MembershipOrder } from "../src/fanout/membership-order";
import { membershipKey } from "../src/fanout/membership-recovery";

// against a model of one gateway's membership feed. Memberships
// change in Postgres by joins, departures and role updates (which leave the
// registry as it is). Changes committed while the lane was lost are never
// delivered. The others are delivered in commit order and numbered at
// ingress; a backlog of two queues them and drops the rest, which the missed
// stream then names. Queued notifications start in order and finish in any
// order (fan-outs run concurrently). A recovery takes its barrier (a number
// of its own), reads what is stored, then decides each membership in any
// order, while delivery, live handling and up to one other recovery go on. Each membership's socket can close, and a new one is
// set up from what is stored at the number current before its read.
// Whatever the interleaving, every open socket must end with exactly what is
// stored, and nothing may be kept once everything is handled.

const PAIRS = 2;
const BACKLOG = 2;
const IN_FLIGHT = 2;
const MAX_RECONNECTS = 3;
const RECOVERIES_AT_ONCE = 2;

const change = fc.record({
  pair: fc.integer({ min: 0, max: PAIRS - 1 }),
  kind: fc.constantFrom("join", "leave", "update"),
});
type Change = typeof change extends fc.Arbitrary<infer C> ? C : never;

const scenario = fc.record({
  initial: fc.array(fc.boolean(), { minLength: PAIRS, maxLength: PAIRS }),
  lost: fc.array(change, { maxLength: 4 }),
  after: fc.array(change, { maxLength: 8 }),
  // The gap read's overlap can name memberships that did not change.
  extra: fc.array(fc.integer({ min: 0, max: PAIRS - 1 }), { maxLength: 2 }),
  choices: fc.array(fc.nat(), { minLength: 128, maxLength: 128 }),
});
type Scenario = typeof scenario extends fc.Arbitrary<infer S> ? S : never;

type Action = "joined" | "left" | "updated";
interface Delivered {
  readonly sequence: number;
  readonly pair: number;
  readonly action: Action;
}

const key = (pair: number) => membershipKey("channel", `user-${pair}`);

// What the notifier, MembershipRecovery and socket setup do with
// MembershipOrder: each step is one decision with the registry change it
// admits, as under the membership's lock. A change numbered `asOf`, live or
// recovered, reaches a socket only when it is newer than the socket's read.
const run = (s: Scenario, maxReconnects = MAX_RECONNECTS) => {
  const order = new MembershipOrder();
  const stored = [...s.initial];
  const registry = [...s.initial];
  const online = s.initial.map(() => true);
  const readAt = s.initial.map(() => 0);
  // A change commits and yields its notification, or nothing when a role
  // update finds no active member.
  const commit = ({ pair, kind }: Change): Action | undefined => {
    if (kind === "update") return stored[pair] ? "updated" : undefined;
    stored[pair] = kind === "join";
    return kind === "join" ? "joined" : "left";
  };
  for (const lost of s.lost) commit(lost);
  const missed = new Set([...s.lost.map((c) => c.pair), ...s.extra]);

  let committed = 0;
  let reconnects = 0;
  const undelivered: Array<{ pair: number; action: Action }> = [];
  const queue: Delivered[] = [];
  const inFlight: Delivered[] = [];
  interface Recovery {
    readonly pairs: number[];
    readonly barrier: number;
    read?: boolean[];
  }
  const recoveries: Recovery[] = [];
  let turn = 0;
  const choose = <T>(options: readonly T[]) =>
    options[(s.choices[turn++ % s.choices.length] ?? 0) % options.length]!;
  const reach = (pair: number, asOf: number, member: boolean) => {
    if (online[pair] && asOf > readAt[pair]!) registry[pair] = member;
  };

  type Step = () => void;
  // Commits after the restored LISTEN, then their delivery in commit order:
  // queued while the backlog has room, else dropped and named as missed.
  const changeSteps = (): Step[] => [
    ...(committed < s.after.length
      ? [
          () => {
            const change = s.after[committed++]!;
            const action = commit(change);
            if (action !== undefined)
              undelivered.push({ pair: change.pair, action });
          },
        ]
      : []),
    ...(undelivered.length > 0
      ? [
          () => {
            const { pair, action } = undelivered.shift()!;
            const sequence = order.next();
            if (queue.length < BACKLOG) {
              order.queued(key(pair));
              queue.push({ sequence, pair, action });
            } else missed.add(pair);
          },
        ]
      : []),
  ];
  // Queued notifications start in order and finish in any order.
  const handlingSteps = (): Step[] => [
    ...(queue.length > 0 && inFlight.length < IN_FLIGHT
      ? [() => inFlight.push(queue.shift()!)]
      : []),
    ...(inFlight.length > 0
      ? [
          () => {
            const handled = choose(inFlight);
            inFlight.splice(inFlight.indexOf(handled), 1);
            const sets = handled.action !== "updated";
            const admitted = order.admitLive(
              key(handled.pair),
              handled.sequence,
              sets,
            );
            if (admitted && sets)
              reach(
                handled.pair,
                handled.sequence,
                handled.action === "joined",
              );
            order.settled(key(handled.pair));
          },
        ]
      : []),
  ];
  // A socket closes; a new one is set up from what is stored.
  const socketSteps = (): Step[] =>
    reconnects >= maxReconnects
      ? []
      : online.map((open, pair) => () => {
          reconnects += 1;
          if (open) online[pair] = false;
          else {
            readAt[pair] = order.current();
            registry[pair] = stored[pair]!;
            online[pair] = true;
          }
        });
  // Recoveries, overlapping: barrier, read, each membership, end. A
  // membership whose socket is closed is only recorded.
  const recoverySteps = (): Step[] => [
    ...(missed.size > 0 && recoveries.length < RECOVERIES_AT_ONCE
      ? [
          () => {
            const pairs = [...missed];
            missed.clear();
            recoveries.push({
              pairs,
              barrier: order.beginRecovery(pairs.map(key)),
            });
          },
        ]
      : []),
    ...recoveries.map((current) => {
      if (current.read === undefined)
        return () => {
          current.read = [...stored];
        };
      if (current.pairs.length === 0)
        return () => {
          recoveries.splice(recoveries.indexOf(current), 1);
        };
      return () => {
        const pair = choose(current.pairs);
        current.pairs.splice(current.pairs.indexOf(pair), 1);
        if (order.admitRecovered(key(pair), current.barrier))
          reach(pair, current.barrier, current.read![pair]!);
      };
    }),
  ];
  const steps = (): Step[] => [
    ...changeSteps(),
    ...handlingSteps(),
    ...socketSteps(),
    ...recoverySteps(),
  ];

  for (let enabled = steps(); enabled.length > 0; enabled = steps())
    choose(enabled)();
  const open = (values: boolean[]) => values.filter((_, i) => online[i]);
  return {
    stored: open(stored),
    registry: open(registry),
    retained: order.retained,
  };
};

describe("membership recovery model", () => {
  it(
    "ends with exactly the stored memberships under any interleaving of delivery, drops, live handling, recovery and socket setup",
    () => {
      fc.assert(
        fc.property(scenario, (s) => {
          const { stored, registry, retained } = run(s);
          expect(registry).toEqual(stored);
          // Everything is handled: nothing older can arrive.
          expect(retained).toBe(0);
        }),
        fuzzParameters(1000),
      );
    },
    fuzzTimeout(),
  );

  it("a departure and rejoin around a recovery of the same membership end as stored", () => {
    // Shrunk counterexample to the rule that skipped any membership a live
    // notification touched during recovery: a join, departure and rejoin of
    // one membership interleaved with the recovery the gap read's overlap
    // asked for.
    const choices = [21, 1339280401, 0, 0, 25, 0, 2147483629, 275830545];
    choices.push(0, 0, 1207959537, 0, 0, 0, 0, 0, 940557333);
    // Without socket steps, so the schedule is the one that was shrunk.
    const { stored, registry } = run(
      {
        initial: [false, false],
        lost: [],
        after: [
          { pair: 0, kind: "join" },
          { pair: 0, kind: "leave" },
          { pair: 0, kind: "join" },
        ],
        extra: [0],
        choices: [...choices, ...Array<number>(128 - choices.length).fill(0)],
      },
      0,
    );
    expect(registry).toEqual(stored);
  });
});
