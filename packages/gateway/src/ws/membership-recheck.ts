import { Effect } from "effect";
import { ParticipantRepository } from "../db/participants";
import type { Connection, UserIdentity } from "./connection";
import type { MembershipRead } from "./connection-registry";
import { Connections } from "./connections";

// Reads after which a socket whose memberships kept changing fails setup.
export const MEMBERSHIP_READ_ATTEMPTS = 5;

// Reads the user's memberships with the membership number taken before the
// read: changes numbered up to it are in what it found.
const makeMembershipRead = Effect.gen(function* () {
  const connections = yield* Connections;
  const participants = yield* ParticipantRepository;
  return Effect.fnUntraced(function* (user: UserIdentity) {
    const readAt = connections.membershipOrder.current();
    const memberships = yield* participants.getUserMemberships(
      user.userId,
      user.applicationId,
    );
    return {
      readAt,
      activations: new Map(
        memberships.map((m) => [m.channel_id, m.activation]),
      ),
    } satisfies MembershipRead;
  });
});

// A socket setup's first read, before the socket is registered.
export const makeMembershipLoad = Effect.gen(function* () {
  const read = yield* makeMembershipRead;
  return Effect.fn("MembershipLoad.read")(function* (user: UserIdentity) {
    const found = yield* read(user);
    return { ids: [...found.activations.keys()], read: found };
  });
});

// After registration, the registered socket's channels become what a second
// read finds: changes handled between the first read and registration never
// reached the socket. The read is applied only when no membership decision
// reached the socket since the read began (one may be newer than what it
// found), checked and written in one synchronous registry step; otherwise it
// is read again. A failed read, or one that never settles, fails setup.
export const makeMembershipRecheck = Effect.gen(function* () {
  const connections = yield* Connections;
  const read = yield* makeMembershipRead;
  return Effect.fn("MembershipRecheck.reconcile")(function* (
    connection: Connection,
  ) {
    for (let attempt = 0; attempt < MEMBERSHIP_READ_ATTEMPTS; attempt += 1) {
      const decisions = connections.membershipDecisions(connection);
      const found = yield* read(connection.principal);
      if (yield* connections.reconcileMemberships(connection, found, decisions))
        return;
    }
    // The socket closes 1011 and its client reconnects.
    yield* Effect.logWarning(
      "Socket setup gave up reading memberships that kept changing",
    ).pipe(Effect.annotateLogs({ attempts: MEMBERSHIP_READ_ATTEMPTS }));
    return yield* Effect.die(
      new Error("Memberships kept changing while socket setup read them"),
    );
  });
});
