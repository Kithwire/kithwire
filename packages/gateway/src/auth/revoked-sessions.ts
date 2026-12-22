import { Context, Effect, Layer } from "effect";
import { Metrics } from "../observability/metrics";
import type { Revocation } from "./revocation";
import { SETUP_TIMEOUT_MS } from "./setup-limits";
import { identityKey, type SessionPrincipal } from "./policy";

export const REVOCATION_CAPACITY = 10_000;

interface Sweep {
  readonly epoch: number;
  readonly startedAt: number;
}

export class RevocationState {
  private readonly sessions = new Map<string, number>();
  private readonly users = new Map<string, number>();
  private readonly authenticated = new WeakSet<SessionPrincipal>();
  private readonly denied = new WeakSet<SessionPrincipal>();
  private overflowEpoch: number | undefined;
  private epoch = 0;
  private readonly sweeps = new Set<Sweep>();
  private lastFailure = -1;
  private recoveredAfter = -1;
  private previousSuccess: Sweep | undefined;

  trust(principal: SessionPrincipal): void {
    this.authenticated.add(principal);
  }

  revoke({ sid, app, user_id }: Revocation): boolean {
    if (sid) this.sessions.set(sid, this.epoch);
    if (app && user_id) this.users.set(identityKey(app, user_id), this.epoch);
    if (this.tombstones > REVOCATION_CAPACITY) {
      const started = this.overflowEpoch === undefined;
      this.overflowEpoch = this.epoch;
      this.sessions.clear();
      this.users.clear();
      return started;
    }
    return false;
  }

  readonly record = (revocation: Revocation) =>
    Effect.suspend(() =>
      this.revoke(revocation)
        ? Effect.logWarning(
            "Authorization revocation tombstones overflowed; using persisted session reads",
          )
        : Effect.void,
    );

  get tombstones(): number {
    return this.sessions.size + this.users.size;
  }

  get overflow(): boolean {
    return this.overflowEpoch !== undefined;
  }

  deny(principal: SessionPrincipal): void {
    this.denied.add(principal);
  }

  isRevoked(principal: SessionPrincipal): boolean {
    return this.denied.has(principal) || this.sessions.has(principal.sessionId);
  }

  needsRead(principal: SessionPrincipal): boolean {
    return (
      !this.authenticated.has(principal) ||
      this.users.has(identityKey(principal.applicationId, principal.userId)) ||
      this.overflow ||
      this.sweeps.size > 0 ||
      this.lastFailure > this.recoveredAfter
    );
  }

  beginSweep(startedAt: number): Sweep {
    const sweep = { epoch: ++this.epoch, startedAt };
    this.sweeps.add(sweep);
    return sweep;
  }

  endSweep(sweep: Sweep, success: boolean): void {
    if (!this.sweeps.delete(sweep)) return;
    if (!success) {
      this.lastFailure = ++this.epoch;
      return;
    }
    if (sweep.epoch > this.lastFailure) this.recoveredAfter = sweep.epoch;
    const previous = this.previousSuccess;
    // Reconnect sweeps can overlap or occur within milliseconds. The margin
    // is sound only after setup-deadline.ts has expired every older setup.
    if (
      previous &&
      sweep.epoch > previous.epoch &&
      sweep.startedAt - previous.startedAt >= SETUP_TIMEOUT_MS
    ) {
      this.prune(previous.epoch);
    }
    if (!previous || sweep.epoch > previous.epoch) this.previousSuccess = sweep;
  }
  private prune(before: number): void {
    for (const tombstones of [this.sessions, this.users])
      for (const [key, recorded] of tombstones)
        if (recorded < before) tombstones.delete(key);
    if (this.overflowEpoch !== undefined && this.overflowEpoch < before)
      this.overflowEpoch = undefined;
  }
}

export class RevokedSessions extends Context.Service<
  RevokedSessions,
  RevocationState
>()("@kithwire/gateway/auth/RevokedSessions") {
  static readonly layer = Layer.effect(
    RevokedSessions,
    Effect.gen(function* () {
      const metrics = yield* Metrics;
      const state = new RevocationState();
      metrics.registerGauge({
        name: "kithwire_authorization_revocation_tombstones",
        help: "Retained session and user revocation tombstones",
        read: () => state.tombstones,
      });
      metrics.registerGauge({
        name: "kithwire_authorization_revocation_overflow",
        help: "Revocation overflow forcing persisted session reads",
        read: () => Number(state.overflow),
      });
      return state;
    }),
  );
}
