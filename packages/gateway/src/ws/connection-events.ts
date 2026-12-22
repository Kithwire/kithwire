import { DateTime, Effect } from "effect";
import { logFailureCause } from "../observability/failure-cause";
import { Presence } from "../presence/presence";
import type { Connection } from "./connection";
import { Connections } from "./connections";
import { Streams } from "./streams";
import { Typing } from "./typing";

export const makeConnectionEvents = Effect.gen(function* () {
  const connections = yield* Connections;
  const presence = yield* Presence;
  const typing = yield* Typing;
  const streams = yield* Streams;
  return {
    established: Effect.fnUntraced(function* (connection: Connection) {
      yield* Effect.logInfo("WebSocket connected");
      yield* connection.send({
        type: "connection.established",
        user_id: connection.userId,
        connected_at: yield* Effect.map(DateTime.now, DateTime.formatIso),
      });
    }),
    presence: Effect.fnUntraced(function* (connection: Connection) {
      yield* presence.connected(
        connection.principal,
        yield* connections.channelsOf(connection),
      );
    }),
    goodbye: Effect.fnUntraced(function* (connection: Connection) {
      yield* typing
        .disconnected(connection.principal)
        .pipe(
          Effect.catchCause((cause) =>
            logFailureCause("WebSocket typing cleanup failed", cause, "Error"),
          ),
        );
      yield* streams
        .disconnected(connection.principal)
        .pipe(
          Effect.catchCause((cause) =>
            logFailureCause("WebSocket Stream cleanup failed", cause, "Error"),
          ),
        );
      yield* presence
        .disconnected(connection.principal)
        .pipe(
          Effect.catchCause((cause) =>
            logFailureCause(
              "WebSocket presence cleanup failed",
              cause,
              "Error",
            ),
          ),
        );
    }),
  };
});
