import { MESSAGE_TOPICS } from "../src/fanout/notify-topics";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Fiber,
  Redacted,
  Effect,
  Layer,
  Queue,
  Stream,
} from "effect";
import { SqlError } from "effect/sql";
import { GatewayConfig } from "../src/config";
import {
  type ListenerProbeOptions,
  type Notification,
  PgListener,
} from "../src/db/pg-listener";
import {
  openSession,
  closeSession,
  subscribeTopic,
} from "../src/db/listener-session";
import { Metrics } from "../src/observability/metrics";
import { createFixturePool, DATABASE_URL } from "./helpers/database";
import { testConfig } from "./helpers/gateway";
import { startPostgresProxy } from "./helpers/tcp-proxy";

const PROBE = { intervalMs: 1000, timeoutMs: 1000, hardTimeoutMs: 20_000 };
const DELIVERY_DEADLINE = "10 seconds";
const RECONNECT_DEADLINE = "20 seconds";
// The one bounded wait: how long "nothing arrives" is observed for.
const SILENCE_WINDOW = "300 millis";
const CHANNEL_COUNT = 256;
const LANES = 4;
const databaseUrlNamed = (databaseUrl: string, applicationName: string) => {
  const url = new URL(databaseUrl);
  url.searchParams.set("application_name", applicationName);
  return url.toString();
};

const listenerLayer = (
  databaseUrl: string,
  listenerConnections = 1,
  probe: ListenerProbeOptions = PROBE,
) =>
  PgListener.layer(probe).pipe(
    Layer.provide(
      GatewayConfig.layer(testConfig({ databaseUrl, listenerConnections })),
    ),
    Layer.provide(Metrics.layer),
  );

interface ListenerOptions {
  readonly connections?: number;
  // Where the listener connects; Postgres itself unless a proxy is put first.
  readonly databaseUrl?: string;
  readonly probe?: ListenerProbeOptions;
}

// A listener whose backends are told apart from every other by their own
// application_name, with the fixture pool as sender and observer.
const openListener = Effect.fnUntraced(function* ({
  connections = 1,
  databaseUrl = DATABASE_URL,
  probe = PROBE,
}: ListenerOptions = {}) {
  const applicationName = `kithwire-listener-${crypto.randomUUID()}`;
  const services = yield* Layer.build(
    listenerLayer(
      databaseUrlNamed(databaseUrl, applicationName),
      connections,
      probe,
    ),
  );
  const listener = Context.get(services, PgListener);
  const pool = yield* Effect.acquireRelease(
    Effect.sync(createFixturePool),
    (created) => Effect.promise(() => created.end()),
  );

  const feed = yield* listener.openFeed();
  const notifications = yield* Queue.unbounded<Notification>();
  const reconnects = yield* Queue.unbounded<void>();
  yield* feed.notifications.pipe(
    Stream.runForEach((notification) =>
      Queue.offer(notifications, notification),
    ),
    Effect.forkScoped,
  );
  yield* feed.reconnects.pipe(
    Stream.runForEach(() => Queue.offer(reconnects, undefined)),
    Effect.forkScoped,
  );

  const backendPids = Effect.promise(async () => {
    const result = await pool.query(
      "SELECT pid FROM pg_stat_activity WHERE application_name = $1",
      [applicationName],
    );
    return result.rows.map((row) => row.pid as number);
  });

  return {
    listener,
    backendPids,
    notify: (channel: string, payload: string) =>
      Effect.promise(() =>
        pool.query("SELECT pg_notify($1, $2)", [channel, payload]),
      ),
    terminateBackend: (pid: number) =>
      Effect.promise(() =>
        pool.query("SELECT pg_terminate_backend($1)", [pid]),
      ),
    nextNotification: Queue.take(notifications).pipe(
      Effect.timeout(DELIVERY_DEADLINE),
    ),
    silence: Queue.take(notifications).pipe(
      Effect.timeoutOption(SILENCE_WINDOW),
    ),
    nextReconnect: Queue.take(reconnects).pipe(
      Effect.timeout(RECONNECT_DEADLINE),
    ),
  };
});

const channelName = (label: string) =>
  `listener_${label}_${crypto.randomUUID().slice(0, 8)}`;

describe("pg listener", () => {
  it.live(
    "listens to all 256 shards through as many backends as it has connections",
    () =>
      Effect.gen(function* () {
        const { backendPids, notify, nextNotification } = yield* openListener({
          connections: LANES,
        });
        const channels = MESSAGE_TOPICS;

        assert.lengthOf(yield* backendPids, LANES);
        for (const channel of channels) yield* notify(channel, "hello");
        const received = new Set<string>();
        for (const _ of channels)
          received.add((yield* nextNotification).channel);
        assert.strictEqual(received.size, CHANNEL_COUNT);
      }),
  );

  it.live("reconnects after its backend is terminated and listens again", () =>
    Effect.gen(function* () {
      const {
        backendPids,
        terminateBackend,
        notify,
        nextNotification,
        nextReconnect,
      } = yield* openListener();
      const channel = "msg_s3f";
      const [before] = yield* backendPids;

      yield* terminateBackend(before ?? 0);
      yield* nextReconnect;

      const after = yield* backendPids;
      assert.lengthOf(after, 1);
      assert.notStrictEqual(after[0], before);
      yield* notify(channel, "after the reconnect");
      assert.strictEqual(
        (yield* nextNotification).payload,
        "after the reconnect",
      );
    }),
  );

  it.live("fails to start when the first connection cannot be made", () =>
    Effect.gen(function* () {
      const unreachable = "postgres://kithwire:kithwire@127.0.0.1:1/kithwire";
      const error = yield* Layer.build(listenerLayer(unreachable)).pipe(
        Effect.scoped,
        Effect.flip,
      );
      assert.isTrue(SqlError.isSqlError(error));
    }),
  );
});

it.live(
  "closes a dead transport even when its initial LISTEN has not finished",
  () =>
    Effect.gen(function* () {
      const proxy = yield* Effect.acquireRelease(
        Effect.promise(startPostgresProxy),
        (started) => Effect.promise(() => started.close()),
      );
      const session = yield* openSession(
        { url: Redacted.make(proxy.databaseUrl) },
        { intervalMs: 100, timeoutMs: 100, hardTimeoutMs: 500 },
      );
      yield* Effect.addFinalizer(() => closeSession(session));
      proxy.freezeOpenConnections();
      const subscribing = yield* Effect.forkScoped(
        subscribeTopic(
          session,
          () => Effect.void,
          channelName("frozen_startup"),
        ),
      );
      const lost = yield* Deferred.await(session.lost).pipe(
        Effect.flip,
        Effect.timeout("3 seconds"),
      );
      assert.strictEqual(lost._tag, "ListenerProbeTimeout");
      const failed = yield* Fiber.join(subscribing).pipe(
        Effect.flip,
        Effect.timeout("3 seconds"),
      );
      assert.isTrue(SqlError.isSqlError(failed));
    }).pipe(Effect.provide(Metrics.layer)),
);
