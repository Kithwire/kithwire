import { PgClient } from "@effect/sql-pg";
import { Duration, Effect, Option } from "effect";
import { PgListener } from "../../db/pg-listener";
import { ReadDatabase } from "../../db/postgres-client";
import type { ReadinessDependency } from "../api/rest-errors";

// How long a pool may take to answer `SELECT 1`, the wait for a pooled
// connection included, before the gateway reports itself not ready. Shorter
// than the image's HEALTHCHECK timeout and than a load balancer's usual probe
// timeout, longer than a busy pool's ordinary wait.
export const READINESS_TIMEOUT = Duration.seconds(2);

// One database probe serves every request that arrives within this window:
// /ready is public, and each probe takes a connection from both pools.
export const READINESS_TTL = Duration.seconds(1);

// Whether this gateway can do its work now: both Postgres pools answer and
// every LISTEN lane holds a live session (a lane that is reconnecting delivers
// nothing, so sockets on it miss messages until it returns). Yields the
// dependencies that failed; empty means ready.
//
// Only the database probe is cached. Lane state is the gateway's own memory:
// it costs nothing to read and is read for every answer, so a lane that drops
// after a successful probe is reported by the next request, not a second later.
export const makeReadiness = Effect.gen(function* () {
  const write = yield* PgClient.PgClient;
  const read = yield* ReadDatabase;
  const listener = yield* PgListener;

  const answers = (sql: PgClient.PgClient) =>
    sql`SELECT 1`.pipe(
      Effect.timeoutOption(READINESS_TIMEOUT),
      Effect.map(Option.isSome),
      // A refused or broken connection is an answer too: not ready.
      Effect.catchCause(() => Effect.succeed(false)),
    );

  const pools = yield* Effect.cachedWithTTL(
    Effect.all(
      { database_write: answers(write), database_read: answers(read) },
      { concurrency: "unbounded" },
    ),
    READINESS_TTL,
  );

  return Effect.gen(function* () {
    const database = yield* pools;
    // After the probe, so the answer never predates a loss the probe outlived.
    const lanes = yield* listener.established;
    const failing: Array<ReadinessDependency> = [];
    if (!database.database_write) failing.push("database_write");
    if (!database.database_read) failing.push("database_read");
    if (!lanes) failing.push("listener");
    return failing;
  });
});
