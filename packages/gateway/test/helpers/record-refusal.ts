import { assert } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { SessionAuth } from "../../src/auth/session-auth";
import { identityKey } from "../../src/auth/policy";
import { Metrics } from "../../src/observability/metrics";
import { ConnectionSetup } from "../../src/ws/connection-setup";
import { ConnectionSlots } from "../../src/ws/connection-slots";
import { Connections } from "../../src/ws/connections";
import { SocketRuntime } from "../../src/ws/socket-runtime";
import { gaugeValue } from "./metrics";
import { RecordSocket } from "./record-socket";

export const exerciseRefusal = Effect.fnUntraced(function* (
  token: string,
  reason: "auth" | "slots" | "shutdown",
) {
  const slots = yield* ConnectionSlots;
  const metrics = yield* Metrics;
  const runtime = yield* SocketRuntime;
  const connections = yield* Connections;
  const auth = yield* SessionAuth;
  const principal = yield* auth.verify(token);
  const held: Array<() => void> = [];
  if (reason === "slots")
    for (let i = 0; i < 5; i++)
      held.push(
        yield* slots.take(
          identityKey(principal.applicationId, principal.userId),
        ),
      );
  if (reason === "shutdown") yield* slots.stopAdmitting;
  const setup = yield* ConnectionSetup.pipe(
    Effect.provide(ConnectionSetup.layer),
  );
  const socket = new RecordSocket();
  const responses: Array<{ status: number; retryAfter: boolean }> = [];
  const listened = yield* gaugeValue(metrics, "kithwire_listener_topics");
  yield* Fiber.join(
    runtime.run(
      setup.accept({
        token: reason === "auth" ? "invalid-session" : token,
        upgrade: (opened) => Effect.sync(() => opened(socket)),
        refuse: (status, retryAfter = false) => {
          responses.push({ status, retryAfter });
        },
      }),
    ),
  );
  assert.deepStrictEqual(
    socket.closes,
    reason === "auth" ? [{ code: 4001, reason: "session_revoked" }] : [],
  );
  assert.deepStrictEqual(
    responses,
    reason === "auth"
      ? []
      : [
          {
            status: reason === "slots" ? 429 : 503,
            retryAfter: reason === "shutdown",
          },
        ],
  );
  socket.peerClose();
  for (const release of held) {
    release();
    release();
  }
  yield* slots.awaitReleased.pipe(Effect.timeout("5 seconds"));
  assert.strictEqual(yield* connections.totalConnections, 0);
  assert.strictEqual(yield* runtime.size, 0);
  assert.strictEqual(
    yield* gaugeValue(metrics, "kithwire_listener_topics"),
    listened,
  );
  assert.strictEqual(
    yield* gaugeValue(metrics, "kithwire_ws_connection_setups"),
    0,
  );
});
