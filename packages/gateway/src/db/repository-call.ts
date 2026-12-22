import { Cause, Duration, Effect, Schema } from "effect";
import { SqlError } from "effect/sql";
import type { GatewayMetrics } from "../observability/metrics";

export type UnexpectedDatabaseFailure =
  | SqlError.SqlError
  | Schema.SchemaError
  | Cause.NoSuchElementError;

const isUnexpectedDatabaseFailure = (
  failure: unknown,
): failure is UnexpectedDatabaseFailure =>
  SqlError.isSqlError(failure) ||
  Schema.isSchemaError(failure) ||
  Cause.isNoSuchElementError(failure);

// Only failures a repository declares stay in the error channel; everything
// else the database boundary can produce is a defect (5000 on WS, 500 on REST).
// TypeScript cannot reduce the generic Exclude that catchIf leaves behind.
const dieOnUnexpectedFailure = <A, E, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, UnexpectedDatabaseFailure>, R> =>
  Effect.catchIf(
    self,
    isUnexpectedDatabaseFailure,
    Effect.die,
  ) as Effect.Effect<A, Exclude<E, UnexpectedDatabaseFailure>, R>;

// Wraps a whole repository call, so the wait for a pooled connection counts.
// It runs for every statement: reading the fiber's Clock directly instead of
// through two generators costs a fifth as much.
const observeDuration =
  (metrics: GatewayMetrics) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.clockWith((clock) => {
      const started = clock.currentTimeNanosUnsafe();
      return Effect.onExit(self, () =>
        Effect.sync(() =>
          metrics.dbQuerySeconds.observe(
            Number(clock.currentTimeNanosUnsafe() - started) / 1e9,
          ),
        ),
      );
    });

// How long a call, the wait for a pooled connection included, may take. A
// link that goes silent without closing (a black-holed route, a frozen
// proxy) otherwise holds its query and its pooled connection for ever: once
// every connection hangs, the gateway serves nothing and cannot stop. An
// interrupted query is drained and its connection retired by sql-pg.
export const REPOSITORY_CALL_TIMEOUT = Duration.seconds(10);

const bounded = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.timeoutOrElse(self, {
    duration: REPOSITORY_CALL_TIMEOUT,
    orElse: () => Effect.die(new Error("Database call timed out")),
  });

// The last argument of every repository method's Effect.fn.
export const repositoryCall = (metrics: GatewayMetrics) => {
  const observe = observeDuration(metrics);
  return <A, E, R>(self: Effect.Effect<A, E, R>) =>
    observe(bounded(dieOnUnexpectedFailure(self)));
};
