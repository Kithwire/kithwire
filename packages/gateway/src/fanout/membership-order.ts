import { Effect, Semaphore } from "effect";

interface PairLock {
  readonly semaphore: Semaphore.Semaphore;
  users: number;
}

// Ingress order of membership changes. Every kithwire_membership
// notification is numbered as it reaches the feed, dropped or not, so the
// numbers follow commit order. Whatever reads memberships from Postgres takes
// a number before its read: every notification numbered up to it committed
// before the read, which therefore supersedes it. That holds for a recovery
// (its barrier, a number of its own), for a socket's reads of its user's
// memberships (its read point, kept by `Connections` per socket) and for the
// fallback that reconnects every socket (a floor under every membership).
// Nothing here depends on how many recoveries run at once or in which order
// they finish.
//
// Per membership (channel and user), the registry holds the state of the
// newest join, departure or recovery applied, and nothing older is applied
// after it, whatever order queued, concurrent and recovered work finishes in.
// A role update leaves membership as it is, so it never stands in for a
// missed join.
//
// A membership's applied number is kept only while a notification of that
// membership is still queued or being handled (an older one may yet arrive),
// or while a recovery has yet to decide it. What is kept is therefore bounded
// by the feed's backlog, the fan-outs in flight and the memberships of the
// recoveries in progress.
export class MembershipOrder {
  #sequence = 0;
  #floor = 0;
  readonly #applied = new Map<string, number>();
  // Notifications of each membership queued or being handled.
  readonly #outstanding = new Map<string, number>();
  // Memberships recoveries in progress have yet to decide.
  readonly #recovering = new Map<string, number>();
  readonly #locks = new Map<string, PairLock>();

  // Numbers a notification as it arrives.
  next(): number {
    this.#sequence += 1;
    return this.#sequence;
  }

  // The newest number given out: what a read of Postgres sent now supersedes.
  current(): number {
    return this.#sequence;
  }

  // A notification of `key` was queued; `settled` once handled or dropped.
  queued(key: string): void {
    this.#outstanding.set(key, (this.#outstanding.get(key) ?? 0) + 1);
  }

  settled(key: string): void {
    const remaining = (this.#outstanding.get(key) ?? 0) - 1;
    if (remaining > 0) this.#outstanding.set(key, remaining);
    else this.#outstanding.delete(key);
    this.#release(key);
  }

  // Whether a live change is newer than the state applied; a join or a
  // departure becomes that state.
  admitLive(key: string, sequence: number, setsMembership: boolean): boolean {
    if (sequence <= this.#floor) return false;
    if (sequence <= (this.#applied.get(key) ?? 0)) return false;
    if (setsMembership) this.#record(key, sequence);
    return true;
  }

  // Every socket reconnects and reads what is stored: nothing numbered until
  // now is applied any more.
  supersedeAll(): void {
    this.#floor = this.#sequence;
    this.#applied.clear();
  }

  // Before a recovery reads `keys`: returns its barrier, a number of its own
  // above every notification it supersedes, so no two recoveries share one
  // and a later recovery is always the newer, whatever order they finish in.
  beginRecovery(keys: ReadonlyArray<string>): number {
    for (const key of keys)
      this.#recovering.set(key, (this.#recovering.get(key) ?? 0) + 1);
    return this.next();
  }

  // Whether what a recovery read at `barrier` is newer than the state
  // applied and than the last reconnect of every socket; it then becomes the
  // state applied. Each key of the recovery is decided once, or released by
  // `endRecovery`.
  admitRecovered(key: string, barrier: number): boolean {
    const admitted =
      barrier > this.#floor && (this.#applied.get(key) ?? 0) < barrier;
    if (admitted) this.#record(key, barrier);
    this.#settleRecovery(key);
    return admitted;
  }

  // Releases the keys a failed or interrupted recovery did not decide.
  endRecovery(undecided: Iterable<string>): void {
    for (const key of undecided) this.#settleRecovery(key);
  }

  // Runs `effect` alone among the effects of the same membership, so a
  // decision and the registry change it admits cannot interleave with another.
  exclusive<A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> {
    return Effect.suspend(() => {
      const lock = this.#lock(key);
      return lock.semaphore
        .withPermits(1)(effect)
        .pipe(Effect.ensuring(Effect.sync(() => this.#unlock(key, lock))));
    });
  }

  // Memberships whose applied number is kept.
  get retained(): number {
    return this.#applied.size;
  }

  #record(key: string, sequence: number): void {
    this.#applied.set(key, Math.max(this.#applied.get(key) ?? 0, sequence));
  }

  #settleRecovery(key: string): void {
    const remaining = (this.#recovering.get(key) ?? 0) - 1;
    if (remaining > 0) this.#recovering.set(key, remaining);
    else this.#recovering.delete(key);
    this.#release(key);
  }

  // Nothing older than the applied state can arrive once no notification of
  // the membership is outstanding and no recovery is deciding it.
  #release(key: string): void {
    if (!this.#outstanding.has(key) && !this.#recovering.has(key))
      this.#applied.delete(key);
  }

  #lock(key: string): PairLock {
    let lock = this.#locks.get(key);
    if (lock === undefined) {
      lock = { semaphore: Semaphore.makeUnsafe(1), users: 0 };
      this.#locks.set(key, lock);
    }
    lock.users += 1;
    return lock;
  }

  #unlock(key: string, lock: PairLock): void {
    lock.users -= 1;
    if (lock.users === 0) this.#locks.delete(key);
  }
}
