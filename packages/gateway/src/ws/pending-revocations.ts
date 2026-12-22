import { identityKey, type SessionPrincipal } from "../auth/policy";

import type { Revocation } from "../auth/revocation";
export type { Revocation } from "../auth/revocation";

// Past this many distinct revocations waiting, one sweep of every session
// is cheaper than remembering them, and keeps the memory bounded.
export const MAX_PENDING_REVOCATIONS = 10_000;

// Revocations notified since the worker last ran.
export class PendingRevocations {
  private sessions = new Set<string>();
  private users = new Set<string>();
  private sweep = false;

  add({ sid, app, user_id }: Revocation): void {
    if (this.sweep) return;
    if (sid) this.sessions.add(sid);
    if (app && user_id) this.users.add(identityKey(app, user_id));
    if (this.sessions.size + this.users.size > MAX_PENDING_REVOCATIONS) {
      this.sweep = true;
      this.sessions = new Set();
      this.users = new Set();
    }
  }

  // "sweep": check every session; otherwise whether a session is revoked.
  drain(): "sweep" | ((principal: SessionPrincipal) => boolean) {
    const { sessions, users, sweep } = this;
    this.sessions = new Set();
    this.users = new Set();
    this.sweep = false;
    if (sweep) return "sweep";
    return (principal) =>
      sessions.has(principal.sessionId) ||
      users.has(identityKey(principal.applicationId, principal.userId));
  }
}
