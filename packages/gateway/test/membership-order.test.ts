import { assert, it as effect } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";
import { MembershipOrder } from "../src/fanout/membership-order";

// What MembershipOrder keeps: a membership's applied number only
// while a notification of that membership is outstanding (an older one may
// still arrive), or while a recovery has yet to decide that membership.
const arrive = (order: MembershipOrder, key: string) => {
  const sequence = order.next();
  order.queued(key);
  return sequence;
};

const handle = (
  order: MembershipOrder,
  key: string,
  sequence: number,
  setsMembership = true,
) => {
  const admitted = order.admitLive(key, sequence, setsMembership);
  order.settled(key);
  return admitted;
};

const handleLive = (
  order: MembershipOrder,
  key: string,
  setsMembership = true,
) => handle(order, key, arrive(order, key), setsMembership);

describe("MembershipOrder", () => {
  it("keeps nothing for memberships no recovery is deciding once their notifications are handled, during a recovery too", () => {
    const order = new MembershipOrder();
    order.beginRecovery(["pending"]);
    for (let n = 0; n < 1000; n++) handleLive(order, `elsewhere-${n}`);
    expect(order.retained).toBe(0);
  });

  it("holds a newer live state for the membership a recovery has yet to decide, until it decides", () => {
    const order = new MembershipOrder();
    const barrier = order.beginRecovery(["pending"]);
    expect(handleLive(order, "pending")).toBe(true);
    expect(order.retained).toBe(1);
    // The departure handled live is newer than the read: not overwritten.
    expect(order.admitRecovered("pending", barrier)).toBe(false);
    expect(order.retained).toBe(0);
  });

  it("refuses a queued notification older than a recovery and forgets the recovery once it is handled", () => {
    const order = new MembershipOrder();
    const queued = arrive(order, "pair");
    const barrier = order.beginRecovery(["pair"]);
    expect(order.admitRecovered("pair", barrier)).toBe(true);
    expect(order.retained).toBe(1);
    expect(handle(order, "pair", queued)).toBe(false);
    expect(order.retained).toBe(0);
  });

  it("forgets a recovery once an older notification of its membership is dropped from the backlog", () => {
    const order = new MembershipOrder();
    arrive(order, "pair");
    order.admitRecovered("pair", order.beginRecovery(["pair"]));
    order.settled("pair");
    expect(order.retained).toBe(0);
  });

  it("lets a role update neither replace the applied state nor make a recovery skip", () => {
    const order = new MembershipOrder();
    const barrier = order.beginRecovery(["pair"]);
    expect(handleLive(order, "pair", false)).toBe(true);
    expect(order.admitRecovered("pair", barrier)).toBe(true);
  });

  it("refuses everything numbered before every socket reconnected, recovered or live", () => {
    const order = new MembershipOrder();
    const queued = arrive(order, "pair");
    const barrier = order.beginRecovery(["recovering"]);
    order.supersedeAll();
    expect(handle(order, "pair", queued)).toBe(false);
    expect(order.admitRecovered("recovering", barrier - 1)).toBe(false);
    expect(handleLive(order, "pair")).toBe(true);
  });

  it("refuses a recovery begun before every socket reconnected, though nothing arrived since", () => {
    const order = new MembershipOrder();
    const barrier = order.beginRecovery(["pair"]);
    order.supersedeAll();
    expect(order.admitRecovered("pair", barrier)).toBe(false);
  });

  it("gives each recovery a number of its own, so the later one is newer whichever finishes first", () => {
    const order = new MembershipOrder();
    const earlier = order.beginRecovery(["pair"]);
    const later = order.beginRecovery(["pair"]);
    expect(later).toBeGreaterThan(earlier);
    expect(order.admitRecovered("pair", later)).toBe(true);
    expect(order.admitRecovered("pair", earlier)).toBe(false);
  });

  it("keeps nothing for finished recoveries when the feed is idle", () => {
    const order = new MembershipOrder();
    for (let n = 0; n < 4096; n++) {
      const key = `recovered-${n}`;
      order.admitRecovered(key, order.beginRecovery([key]));
      order.endRecovery([]);
    }
    expect(order.retained).toBe(0);
  });

  it("keeps nothing for other memberships handled while one earlier notification is still in flight", () => {
    const order = new MembershipOrder();
    arrive(order, "slow");
    for (let n = 0; n < 4096; n++) handleLive(order, `elsewhere-${n}`);
    expect(order.retained).toBe(0);
  });

  it("releases what a recovery that failed before deciding was holding", () => {
    const order = new MembershipOrder();
    order.beginRecovery(["pair"]);
    handleLive(order, "pair");
    expect(order.retained).toBe(1);
    order.endRecovery(["pair"]);
    expect(order.retained).toBe(0);
  });
});

effect.effect(
  "runs separate memberships at once and frees a membership's lock when its holder and a waiter are interrupted",
  () =>
    Effect.gen(function* () {
      const order = new MembershipOrder();
      const inside = yield* Deferred.make<void>();
      const holder = yield* Effect.forkChild(
        order.exclusive(
          "a",
          Deferred.succeed(inside, undefined).pipe(
            Effect.andThen(Effect.never),
          ),
        ),
      );
      yield* Deferred.await(inside);
      const waiter = yield* Effect.forkChild(
        order.exclusive("a", Effect.never),
      );
      yield* order.exclusive("b", Effect.void);
      yield* Fiber.interrupt(waiter);
      yield* Fiber.interrupt(holder);
      assert.equal(yield* order.exclusive("a", Effect.succeed(3)), 3);
    }),
);
