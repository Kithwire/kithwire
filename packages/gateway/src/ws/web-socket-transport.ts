import { Duration, Effect, Layer } from "effect";
import { ConnectionSlots } from "./connection-slots";
import { Connections } from "./connections";
import { HeartbeatSockets } from "./heartbeat-web-socket";
import { SHUTDOWN_REASON } from "./connection";

const SHUTDOWN_CODE = 1001;
// How long a closing socket may take to answer the close frame before it is
// cut off; without it a client that never answers holds shutdown for ws's 30s.
export const CLOSE_HANDSHAKE_TIMEOUT = Duration.seconds(3);

export interface WebSocketTransportOptions {
  readonly drainMs: number;
}

// Waits for every connection to end; after `CLOSE_HANDSHAKE_TIMEOUT` the
// sockets that are still open are cut off, which ends their connections.
const awaitConnectionsEnded = (
  slots: ConnectionSlots["Service"],
  sockets: HeartbeatSockets["Service"],
) =>
  slots.awaitReleased.pipe(
    Effect.andThen(sockets.awaitClosed),
    Effect.timeoutOrElse({
      duration: CLOSE_HANDSHAKE_TIMEOUT,
      orElse: () =>
        sockets.terminateAll.pipe(
          Effect.andThen(
            slots.awaitReleased.pipe(
              Effect.andThen(sockets.awaitClosed),
              Effect.timeoutOrElse({
                duration: CLOSE_HANDSHAKE_TIMEOUT,
                orElse: () =>
                  Effect.logWarning(
                    "WebSocket connections still open after being cut off",
                  ),
              }),
            ),
          ),
        ),
    }),
  );

// No new connections; every client is told, gets `drainMs` to move elsewhere,
// and is closed with 1001; then the connections' scopes are released
// (presence, Streams, LISTENs). Nobody connected means nobody to wait for.
const drain = (
  connections: Connections["Service"],
  slots: ConnectionSlots["Service"],
  sockets: HeartbeatSockets["Service"],
  drainMs: number,
) =>
  Effect.gen(function* () {
    yield* Effect.logInfo("Shutting down gracefully");
    yield* slots.stopAdmitting;
    if ((yield* connections.totalConnections) > 0) {
      yield* connections.announceShutdown;
      yield* Effect.sleep(Duration.millis(drainMs));
      yield* connections.closeAll(SHUTDOWN_CODE, SHUTDOWN_REASON);
    }
    yield* awaitConnectionsEnded(slots, sockets);
  });

// What keeps the WebSocket connections healthy and what ends them. Provide it
// on top of the HTTP server: layers are released top first, so the drain runs
// while the server still accepts requests and the database is still up.
export const webSocketTransportLayer = ({
  drainMs,
}: WebSocketTransportOptions) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const connections = yield* Connections;
      const slots = yield* ConnectionSlots;
      const sockets = yield* HeartbeatSockets;

      yield* Effect.forkScoped(Effect.forever(sockets.ping));
      yield* Effect.addFinalizer(() =>
        drain(connections, slots, sockets, drainMs),
      );
    }),
  );
