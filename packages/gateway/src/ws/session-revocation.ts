import { AuthorizationSnapshots } from "../auth/authorization-snapshots";
import { RevokedSessions } from "../auth/revoked-sessions";
import { Clock, Duration, Effect, Layer, Queue, Schema, Stream } from "effect";
import { SessionRepository } from "../db/sessions";
import { PgListener } from "../db/pg-listener";
import { AUTH_TOPIC } from "../fanout/notify-topics";
import { logFailureCause } from "../observability/failure-cause";
import { type Connection, SESSION_REVOKED } from "./connection";
import { closeSession, type SessionCloseSite } from "./session-close";
import { Connections } from "./connections";
import { makeRevocationIngress } from "./revocation-ingress";
import { PendingRevocations } from "./pending-revocations";

const Revocation = Schema.Struct({
  sid: Schema.optionalKey(Schema.String),
  app: Schema.optionalKey(Schema.String),
  user_id: Schema.optionalKey(Schema.String),
});
const decodeRevocation = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Revocation),
);
// Catches what a lost notification missed.
export const SESSION_SWEEP_INTERVAL = Duration.seconds(60);
const CLOSES_IN_FLIGHT = 8;

// Validation and cache flushing must continue even when the close worker is
// blocked on a socket. Only principals actually read may be marked revoked.
const makeSessionSweep = Effect.gen(function* () {
  const connections = yield* Connections;
  const sessions = yield* SessionRepository;
  const snapshots = yield* AuthorizationSnapshots;
  const revocations = yield* RevokedSessions;
  // Only the sockets whose sessions it read: one that connected while the
  // read was in flight is not in `active`, and is not revoked.
  return Effect.gen(function* () {
    snapshots.flush();
    const sweep = revocations.beginSweep(yield* Clock.currentTimeMillis);
    const read = yield* connections.allConnections;
    const revoked = yield* Effect.gen(function* () {
      const active = yield* sessions.activePrincipals(
        read.map((c) => c.principal),
        yield* Clock.currentTimeMillis,
      );
      const denied = read.filter((c) => !active.has(c.principal));
      if (snapshots.enabled)
        for (const connection of denied) revocations.deny(connection.principal);
      return denied;
    }).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => revocations.endSweep(sweep, exit._tag === "Success")),
      ),
    );
    return revoked;
  }).pipe(
    Effect.catchCause((cause) =>
      logFailureCause("Session sweep failed", cause, "Error").pipe(
        Effect.as([] as ReadonlyArray<Connection>),
      ),
    ),
  );
});

const closeAll = (revoked: ReadonlyArray<Connection>, site: SessionCloseSite) =>
  Effect.forEach(
    revoked,
    (connection) => closeSession(connection, SESSION_REVOKED, site),
    { discard: true, concurrency: CLOSES_IN_FLIGHT },
  );

const makeCloseQueue = Effect.gen(function* () {
  const connections = yield* Connections;
  const snapshots = yield* AuthorizationSnapshots;
  const ingress = yield* makeRevocationIngress;
  const affected = new Set<Connection>();
  const swept = new Set<Connection>();
  const pending = new PendingRevocations();
  const closeScheduled = Effect.fnUntraced(function* (
    scheduled: Set<Connection>,
    site: SessionCloseSite,
  ) {
    const batch = [...scheduled];
    scheduled.clear();
    yield* closeAll(batch, site);
  });
  return {
    scheduleSweep: (validated: ReadonlyArray<Connection>) => {
      for (const connection of validated) swept.add(connection);
    },
    notified: Effect.fnUntraced(function* (revocation: typeof Revocation.Type) {
      for (const connection of yield* ingress(revocation))
        affected.add(connection);
      pending.add(revocation);
    }),
    drain: Effect.fnUntraced(function* (
      validate: Effect.Effect<ReadonlyArray<Connection>>,
    ) {
      yield* closeScheduled(swept, "sweep");
      const revoked = pending.drain();
      if (revoked === "sweep") {
        affected.clear();
        yield* closeAll(yield* validate, "sweep");
      } else if (snapshots.enabled)
        yield* closeScheduled(affected, "revocation");
      else
        yield* closeAll(
          (yield* connections.allConnections).filter((c) =>
            revoked(c.principal),
          ),
          "revocation",
        );
    }),
  };
});

const makeRevoker = Effect.gen(function* () {
  const validate = yield* makeSessionSweep;
  const snapshots = yield* AuthorizationSnapshots;
  const queue = yield* makeCloseQueue;
  const wake = yield* Queue.dropping<void>(1);
  yield* Effect.addFinalizer(() => Queue.shutdown(wake));
  return {
    sweep: Effect.gen(function* () {
      const validated = yield* validate;
      if (!snapshots.enabled) return yield* closeAll(validated, "sweep");
      queue.scheduleSweep(validated);
      yield* Queue.offer(wake, undefined);
    }).pipe(
      Effect.catchCause((cause) =>
        logFailureCause("Session sweep failed", cause, "Error"),
      ),
    ),
    notified: (revocation: typeof Revocation.Type) =>
      queue
        .notified(revocation)
        .pipe(Effect.andThen(Queue.offer(wake, undefined))),
    worker: Queue.take(wake).pipe(
      Effect.andThen(queue.drain(validate)),
      Effect.forever,
    ),
  };
});

// Closes the sockets of sessions that were revoked or whose user was
// disabled, as notified, after a listener reconnect and every minute.
export const sessionRevocationLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const listener = yield* PgListener;
    // A feed of its own: a slow policy read never delays revocation.
    const feed = yield* listener.openFeed((topic) => topic === AUTH_TOPIC);
    const revoker = yield* makeRevoker;
    yield* Effect.forkScoped(revoker.worker);

    yield* feed.notifications.pipe(
      Stream.runForEach(({ payload }) =>
        decodeRevocation(payload).pipe(
          Effect.flatMap(revoker.notified),
          Effect.catchCause((cause) =>
            logFailureCause(
              "Session authentication notification failed",
              cause,
              "Error",
            ),
          ),
        ),
      ),
      Effect.forkScoped,
    );
    yield* revoker.sweep.pipe(
      Effect.delay(SESSION_SWEEP_INTERVAL),
      Effect.forever,
      Effect.forkScoped,
    );
    // Revocations missed while disconnected or behind: sweep them all.
    yield* Stream.merge(feed.reconnects, feed.missed).pipe(
      Stream.runForEach(() => revoker.sweep),
      Effect.forkScoped,
    );
  }),
);
