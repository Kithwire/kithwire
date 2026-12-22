const EVICT_EVERY_CHECKS = 1000;

// What a key still owed its bucket at its last check.
interface Debt {
  // Units still to refill, `periodMs` each: the same in any multiplier.
  owed: number;
  // The time of that check, in ms.
  at: number;
  // The multiplier that check gave, which refills the debt until the next.
  multiplier: number;
}

// GCRA per key: refills `capacity` units per `periodMs`, with an optional
// smaller `burstCapacity`. After idle at most that burst is admitted; over
// any interval t, at most burstCapacity + rate × t units. A steady rate up
// to the limit always passes. Pure: the caller supplies the time.
//
// A check may give the key a whole-number `multiplier`: its bucket is then
// one of `multiplier` × capacity and `multiplier` × burstCapacity, refilling
// `multiplier` times as fast. Changing a key's multiplier keeps the units it
// has spent and changes only its bucket's size and refill rate, from the
// first check that gives the new multiplier.
//
// Each key keeps what it owes relative to its own last check (its GCRA
// arrival time less that check's time), never relative to the limiter's
// start. The debt is an integer bounded by the bucket, `periodMs` per unit,
// refilled by `capacity` × multiplier per ms, so a burst of exactly the
// bucket's size is never refused by rounding, however long the gateway has
// run. A key that owes nothing holds a full bucket, the same as an unknown
// key, so it is evicted.
export class GcraLimiter {
  private readonly debts = new Map<string, Debt>();
  private readonly tolerance: number;
  private checksSinceEviction = 0;

  constructor(
    private readonly capacity: number,
    private readonly periodMs: number,
    burstCapacity = capacity,
  ) {
    this.tolerance = burstCapacity * periodMs;
  }

  // The keys whose bucket is not full, plus full ones not yet evicted.
  get trackedKeys(): number {
    return this.debts.size;
  }

  // Takes `cost` units from the key's bucket; false, taking nothing, when the
  // bucket holds fewer.
  allow(key: string, now: number, cost = 1, multiplier = 1): boolean {
    this.evictFullEvery(now);
    const debt = this.debts.get(key);
    const owed = debt === undefined ? 0 : this.owedAt(debt, now);
    const next = owed + cost * this.periodMs;
    const allowed = next <= this.tolerance * multiplier;
    if (debt === undefined) {
      if (allowed) this.debts.set(key, { owed: next, at: now, multiplier });
      return allowed;
    }
    // A refused check records the refill so far too, so a new multiplier
    // refills only from this check on.
    debt.owed = allowed ? next : owed;
    debt.at = Math.max(debt.at, now);
    debt.multiplier = multiplier;
    return allowed;
  }

  // What `debt` still owes at `now`. A clock that went back refills nothing.
  // Once the refill covers the debt the product need not be exact, only
  // larger: below that it is at most the debt, far under 2^53.
  private owedAt(debt: Debt, now: number): number {
    const elapsed = Math.max(0, now - debt.at);
    return Math.max(0, debt.owed - elapsed * this.capacity * debt.multiplier);
  }

  private evictFullEvery(now: number): void {
    if (++this.checksSinceEviction < EVICT_EVERY_CHECKS) return;
    this.checksSinceEviction = 0;
    for (const [key, debt] of this.debts)
      if (this.owedAt(debt, now) === 0) this.debts.delete(key);
  }
}
