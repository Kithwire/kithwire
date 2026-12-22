import { AuthorizationSnapshots } from "../auth/authorization-snapshots";
import {
  type Cause,
  Clock,
  Effect,
  Layer,
  Queue,
  Schema,
  Stream,
} from "effect";
import {
  Access,
  type DeliveryAuthorization,
  memberCapabilities,
  sessionIsActive,
} from "../auth/access";
import { PgListener } from "../db/pg-listener";
import { CONTROL_TOPIC } from "../fanout/notify-topics";
import { logFailureCause } from "../observability/failure-cause";
import { type Connection, SESSION_REVOKED } from "./connection";
import { closeSession } from "./session-close";
import type { AuthorizationGuard } from "./authorization-generations";
import { Connections } from "./connections";
import {
  type CapabilityChange,
  PendingCapabilities,
} from "./pending-capabilities";

const ControlChange = Schema.Struct({
  app: Schema.String,
  channel_id: Schema.optionalKey(Schema.String),
});
const decodeControlChange = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ControlChange),
);
const WRITES_IN_FLIGHT = 8;
const FENCE_RETRY_DELAY = "100 millis";

const logRefreshFailure = (cause: Cause.Cause<unknown>) =>
  logFailureCause("Session capability notification failed", cause, "Error");

// Sends one socket its capabilities in the channels that changed.
const sendCapabilities = Effect.fnUntraced(
  function* (
    connection: Connection,
    channelIds: ReadonlyArray<string>,
    guard: AuthorizationGuard,
    authorization: DeliveryAuthorization,
    retry: (channelId: string) => void,
  ) {
    const { principal } = connection;
    for (const id of channelIds) {
      const now = yield* Clock.currentTimeMillis;
      if (!sessionIsActive(authorization, principal, now))
        return yield* closeSession(
          connection,
          SESSION_REVOKED,
          "capability_refresh",
        );
      if (
        authorization.isCurrent?.(id) === false ||
        !guard.isCurrent(id, connection)
      ) {
        retry(id);
        continue;
      }
      if (authorization.unavailableChannels.has(id)) continue;
      // A join wake and a control refresh can overlap; a socket gets one
      // attempt per channel generation.
      if (!guard.claimCapability(id, connection)) continue;
      yield* connection.send({
        type: "channel.capabilities",
        channel_id: id,
        capabilities: [...memberCapabilities(authorization, principal, id)],
      });
    }
  },
  Effect.catchCause((cause) =>
    logFailureCause("Capability recipient delivery failed", cause),
  ),
);

// Reads authority once for an application's affected sockets and sends each
// its capabilities.
const makeRefresh = Effect.gen(function* () {
  const connections = yield* Connections;
  const access = yield* Access;
  return Effect.fn("CapabilityRefresh.refresh")(function* (
    app: string,
    { channels, targets }: CapabilityChange,
    retry: (channelId: string) => void,
  ) {
    const sockets = (yield* connections.allConnections).filter(
      (c) => c.principal.applicationId === app && (!targets || targets.has(c)),
    );
    if (sockets.length === 0) return;
    const subscriptions = yield* Effect.forEach(sockets, (connection) =>
      Effect.map(connections.channelsOf(connection), (ids) => ({
        connection,
        ids: [...ids].filter((id) => !channels || channels.has(id)),
      })),
    );
    const ids = subscriptions.flatMap((s) => s.ids);
    const guard = yield* connections.authorizationGuard(app, ids);
    const authorization = yield* access.delivery(
      sockets.map((c) => c.principal),
      ids,
    );
    yield* Effect.forEach(
      subscriptions,
      ({ connection, ids }) =>
        sendCapabilities(connection, ids, guard, authorization, retry),
      { concurrency: WRITES_IN_FLIGHT, discard: true },
    );
  });
});

// Coalesces changes for a worker; no database work on ingress.
const makeRefreshQueue = Effect.gen(function* () {
  const connections = yield* Connections;
  const refresh = yield* makeRefresh;
  const snapshots = yield* AuthorizationSnapshots;
  const pending = new PendingCapabilities();
  const wake = yield* Queue.dropping<void>(1);
  yield* Effect.addFinalizer(() => Queue.shutdown(wake));

  const prunePending = Effect.gen(function* () {
    const connected = new Set(yield* connections.allConnections);
    pending.prune(
      (socket) => connected.has(socket),
      yield* connections.authorizationScopes,
    );
  });

  return {
    // In-flight deliveries are fenced at once; the slow recomputation waits
    // for the worker.
    schedule: Effect.fnUntraced(function* (app: string, channelId?: string) {
      if (!(yield* connections.invalidateAuthorization(app, channelId))) return;
      yield* prunePending;
      pending.invalidated(app, channelId);
      yield* Queue.offer(wake, undefined);
    }),
    // The commit's control notification owns invalidation and the global
    // refresh; a join only wakes its new recipients.
    joined: Effect.fnUntraced(function* (
      app: string,
      channelId: string,
      joined: ReadonlyArray<Connection>,
    ) {
      yield* prunePending;
      pending.joined(app, channelId, joined);
      yield* Queue.offer(wake, undefined);
    }),
    worker: Effect.gen(function* () {
      while (true) {
        yield* Queue.take(wake);
        let retryPending = false;
        for (const [app, change] of pending.drain())
          yield* refresh(app, change, (id) => {
            if (!snapshots.enabled) return;
            pending.invalidated(app, id);
            retryPending = true;
          }).pipe(Effect.catchCause(logRefreshFailure));
        if (retryPending) {
          yield* Effect.sleep(FENCE_RETRY_DELAY);
          yield* Queue.offer(wake, undefined);
        }
      }
    }),
  };
});

// Sends a socket what it may now do in its channels after an authorization
// change (policy, channel state, membership) or after it joined a channel.
export const capabilityRefreshLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const snapshots = yield* AuthorizationSnapshots;
    const listener = yield* PgListener;
    const connections = yield* Connections;
    // A feed of its own: a slow policy read never delays session revocation.
    const feed = yield* listener.openFeed((topic) => topic === CONTROL_TOPIC);
    const queue = yield* makeRefreshQueue;
    yield* connections.watchChannelJoins(queue.joined);
    yield* Effect.forkScoped(queue.worker);

    yield* feed.notifications.pipe(
      Stream.runForEach(({ payload }) =>
        decodeControlChange(payload).pipe(
          Effect.flatMap((change) =>
            queue.schedule(change.app, change.channel_id),
          ),
          Effect.catchCause(logRefreshFailure),
        ),
      ),
      Effect.forkScoped,
    );

    // Changes notified while Postgres was unreachable, or dropped while this
    // feed was behind, were missed: refresh every connected application.
    yield* Stream.merge(feed.reconnects, feed.missed).pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          snapshots.flush();
          const apps = new Set(
            (yield* connections.allConnections).map(
              (c) => c.principal.applicationId,
            ),
          );
          for (const app of apps) yield* queue.schedule(app);
        }),
      ),
      Effect.forkScoped,
    );
  }),
);
