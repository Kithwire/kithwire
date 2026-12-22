import { Effect } from "effect";
import { AuthorizationSnapshots } from "../auth/authorization-snapshots";
import type { Revocation } from "../auth/revocation";
import {
  RevokedSessions,
  type RevocationState,
} from "../auth/revoked-sessions";
import { Connections } from "./connections";

// Denial is recorded before any close can block the notification worker.
export const revocationIngress = (
  snapshots: Pick<AuthorizationSnapshots["Service"], "enabled">,
  revocations: RevocationState,
  affected: Connections["Service"]["affected"],
) =>
  Effect.fnUntraced(function* (revocation: Revocation) {
    if (!snapshots.enabled) return [];
    yield* revocations.record(revocation);
    const connections = yield* affected(revocation);
    for (const connection of connections)
      revocations.deny(connection.principal);
    return connections;
  });

export const makeRevocationIngress = Effect.gen(function* () {
  return revocationIngress(
    yield* AuthorizationSnapshots,
    yield* RevokedSessions,
    (yield* Connections).affected,
  );
});
