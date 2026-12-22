import { PgConnection } from "@effect/sql-pg";
import { Deferred, Effect, Exit, Scope, Stream } from "effect";
import type { SqlError } from "effect/sql";

import {
  awaitProbeAnswer,
  observeProbeAnswer,
  type ListenerProbeOptions,
  type ListenerProbeTimeout,
  type ProbeActivity,
} from "./listener-probe";
import { Metrics } from "../observability/metrics";
import {
  checkpointQuery,
  decodeCheckpoint,
  type ListenerCheckpoint,
} from "./listener-checkpoint";

export type Notification = PgConnection.Notification;
export {
  type ListenerProbeOptions,
  ListenerProbeTimeout,
} from "./listener-probe";

export type ConnectionLost = SqlError.SqlError | ListenerProbeTimeout;

// One Postgres backend, pinned so that every LISTEN shares it. `lost` fails
// with the first reason the connection stopped being usable.
export interface Session {
  // Closed first: that fails whatever still waits on the connection, so
  // nothing blocks on a link that no longer answers.
  readonly connectionScope: Scope.Closeable;
  // Owns the pin, the probe and the fixed topic readers.
  readonly scope: Scope.Closeable;
  readonly pinned: PgConnection.PgConnection;
  readonly lost: Deferred.Deferred<never, ConnectionLost>;
  readonly activity: ProbeActivity;
  checkpoint: ListenerCheckpoint | undefined;
}

const closeQuietly = (scope: Scope.Closeable) => Scope.close(scope, Exit.void);

const closeScopes = (
  connectionScope: Scope.Closeable,
  scope: Scope.Closeable,
) => closeQuietly(connectionScope).pipe(Effect.andThen(closeQuietly(scope)));

export const closeSession = ({ connectionScope, scope }: Session) =>
  closeScopes(connectionScope, scope);

const probeUntilLost = Effect.fnUntraced(function* (
  session: Session,
  probe: ListenerProbeOptions,
) {
  const metrics = yield* Metrics;
  const probeOnce = Effect.gen(function* () {
    const query = yield* Effect.forkIn(
      session.pinned.query(checkpointQuery),
      session.scope,
    );
    const rows = yield* observeProbeAnswer(
      awaitProbeAnswer(query, probe, session.activity, {
        onDelay: Effect.sync(() => metrics.listenerProbeWaits.inc()),
      }),
      probe,
      metrics,
    );
    session.checkpoint = yield* decodeCheckpoint(rows.rows).pipe(
      Effect.catch(() =>
        Effect.logWarning(
          "Invalid LISTEN checkpoint; future gap recovery will resync lane shards",
        ).pipe(Effect.as(undefined)),
      ),
    );
    yield* Effect.sleep(probe.intervalMs);
  });
  yield* probeOnce.pipe(
    Effect.forever,
    Effect.catch((reason) => Deferred.fail(session.lost, reason)),
  );
});

export const openSession = Effect.fn("PgListener.openSession")(function* (
  connection: PgConnection.Config,
  probe: ListenerProbeOptions,
) {
  const connectionScope = yield* Scope.make();
  const scope = yield* Scope.make();
  const opened = Effect.gen(function* () {
    const connected = yield* Scope.provide(
      PgConnection.make(connection),
      connectionScope,
    );
    // Pinned once: listening on an unpinned connection pins it exclusively,
    // so a second LISTEN would wait forever.
    const pinned = yield* Scope.provide(connected.pin, scope);
    const session: Session = {
      connectionScope,
      scope,
      pinned,
      lost: yield* Deferred.make<never, ConnectionLost>(),
      activity: { notifications: 0 },
      checkpoint: undefined,
    };
    // Loss must close transport even while startup is still waiting on LISTEN.
    yield* Deferred.await(session.lost).pipe(
      Effect.catch(() => closeQuietly(connectionScope)),
      Effect.forkIn(scope),
    );
    yield* Effect.forkIn(probeUntilLost(session, probe), scope);
    return session;
  });
  return yield* opened.pipe(
    Effect.onError(() => closeScopes(connectionScope, scope)),
  );
});

// Hands each notification of a topic to the listener's consumers.
export type Publish = (notification: Notification) => Effect.Effect<void>;

// Untraced: the lane session's scope and topic reader retain their context
// for as long as that session lives (docs/contributing/conventions.md "Effect").
export const subscribeTopic = Effect.fnUntraced(function* (
  session: Session,
  publish: Publish,
  topic: string,
) {
  const scope = session.scope;
  yield* Scope.provide(session.pinned.listen(topic), scope).pipe(
    Effect.flatMap((queue) =>
      Stream.fromQueue(queue).pipe(
        Stream.runForEach((notification) => {
          session.activity.notifications++;
          return publish(notification);
        }),
        // A failed queue means the connection failed.
        Effect.catch((reason) => Deferred.fail(session.lost, reason)),
        Effect.forkIn(scope),
      ),
    ),
    Effect.onError(() => closeQuietly(scope)),
  );
});
