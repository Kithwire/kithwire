import { assert } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { SessionAuth } from "../../src/auth/session-auth";
import { ParticipantRepository } from "../../src/db/participants";
import { Metrics } from "../../src/observability/metrics";
import { ConnectionSetup } from "../../src/ws/connection-setup";
import { ConnectionSlots } from "../../src/ws/connection-slots";
import { Connections } from "../../src/ws/connections";
import { SocketRuntime } from "../../src/ws/socket-runtime";
import { gaugeValue } from "./metrics";
import { RecordSocket } from "./record-socket";

export const SETUP_STEPS = [
  "authentication",
  "slot",
  "upgrade",
  "expiry",
  "memberships",
  "recheck",
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupEnd = "peer" | "interrupt" | "failure" | "complete";

export const exerciseSetup = Effect.fnUntraced(function* (
  token: string,
  step: SetupStep,
  end: SetupEnd,
  duplicateCloses: number,
) {
  const runtime = yield* SocketRuntime;
  const connections = yield* Connections;
  const metrics = yield* Metrics;
  const auth = yield* SessionAuth;
  const participants = yield* ParticipantRepository;
  const slots = yield* ConnectionSlots;
  const baseline = yield* gaugeValue(metrics, "kithwire_listener_topics");
  const entered = yield* Deferred.make<void>();
  const proceed = yield* Deferred.make<void>();
  const checkpoint = (at: SetupStep) =>
    at !== step
      ? Effect.void
      : Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(proceed)),
          Effect.andThen(
            end === "failure"
              ? Effect.die("injected setup boundary failure")
              : Effect.void,
          ),
        );
  let reads = 0;
  const layer = ConnectionSetup.layer.pipe(
    Layer.provide(
      Layer.succeed(SessionAuth, {
        ...auth,
        verify: (value) =>
          checkpoint("authentication").pipe(Effect.andThen(auth.verify(value))),
      }),
    ),
    Layer.provide(
      Layer.succeed(ParticipantRepository, {
        ...participants,
        getUserMemberships: (user, app) =>
          checkpoint(reads === 0 ? "expiry" : "recheck").pipe(
            Effect.andThen(participants.getUserMemberships(user, app)),
            Effect.tap(() =>
              checkpoint(++reads === 1 ? "memberships" : "recheck"),
            ),
          ),
      }),
    ),
  );
  const setup = yield* ConnectionSetup.pipe(Effect.provide(layer));
  const socket = new RecordSocket();
  const responses: number[] = [];
  let upgraded = false;
  const fiber = yield* Effect.acquireRelease(
    Effect.sync(() =>
      runtime.run(
        setup.accept({
          token,
          upgrade: (opened) =>
            checkpoint("slot").pipe(
              Effect.andThen(
                Effect.sync(() => {
                  upgraded = true;
                  opened(socket);
                }),
              ),
              Effect.andThen(checkpoint("upgrade")),
            ),
          refuse: (status) => {
            responses.push(status);
          },
        }),
      ),
    ),
    Fiber.interrupt,
  );
  yield* Deferred.await(entered).pipe(Effect.timeout("5 seconds"));
  if (end === "peer") {
    socket.peerClose();
    fiber.interruptUnsafe();
  } else if (end === "interrupt") fiber.interruptUnsafe();
  else yield* Deferred.succeed(proceed, undefined);
  yield* Fiber.await(fiber);
  // A failed re-read fails setup like the first read.
  if (end === "complete") {
    assert.strictEqual(socket.frames[0]?.["type"], "connection.established");
    assert.strictEqual(yield* connections.totalConnections, 1);
    yield* runtime.size.pipe(
      Effect.repeat({ until: (n) => n === 0 }),
      Effect.timeout("5 seconds"),
    );
    socket.peerClose();
  }
  for (let i = 0; i < duplicateCloses; i++) socket.peerClose();
  yield* runtime.size.pipe(
    Effect.repeat({ until: (n) => n === 0 }),
    Effect.timeout("5 seconds"),
  );
  assert.strictEqual(yield* connections.totalConnections, 0);
  assert.strictEqual(
    yield* gaugeValue(metrics, "kithwire_listener_topics"),
    baseline,
  );
  assert.strictEqual(
    yield* gaugeValue(metrics, "kithwire_ws_connection_setups"),
    0,
  );
  yield* slots.awaitReleased.pipe(Effect.timeout("5 seconds"));
  const failsAfterUpgrade = end === "failure" && upgraded;
  const interruptedAfterUpgrade = end === "interrupt" && upgraded;
  assert.deepStrictEqual(
    socket.closes,
    failsAfterUpgrade
      ? [{ code: 1011, reason: "Failed to load memberships" }]
      : interruptedAfterUpgrade
        ? [{ code: 1000, reason: "" }]
        : [],
  );
  socket.peerClose();
  assert.deepStrictEqual(
    responses,
    end === "failure" && !upgraded ? [500] : [],
  );
}, Effect.scoped);
