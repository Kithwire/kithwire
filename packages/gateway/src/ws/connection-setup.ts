import { Context, Effect, Layer, Option } from "effect";
import { AuthorizationSnapshots } from "../auth/authorization-snapshots";
import { identityKey } from "../auth/policy";
import { SessionAuth } from "../auth/session-auth";
import { Metrics } from "../observability/metrics";
import { SESSION_REVOKED } from "./connection";
import { ConnectionAdmission } from "./connection-admission";
import {
  connectionAnnotations,
  makeConnectionRegistration,
} from "./connection-registration";
import { ConnectionSlots } from "./connection-slots";
import {
  HeartbeatSockets,
  type HeartbeatWebSocket,
} from "./heartbeat-web-socket";
import { logSessionClose } from "./session-close";
import { SetupAttempt } from "./setup-attempt";
import { setupDeadline, type SetupDeadline } from "./setup-deadline";

export interface PendingUpgrade {
  readonly token: string;
  upgrade(opened: (socket: HeartbeatWebSocket) => void): Effect.Effect<void>;
  refuse(status: number, retryAfter?: boolean): void;
}

const makeAdmittedSetup = Effect.gen(function* () {
  const admission = yield* ConnectionAdmission;
  const auth = yield* SessionAuth;
  const slots = yield* ConnectionSlots;
  const heartbeat = yield* HeartbeatSockets;
  const snapshots = yield* AuthorizationSnapshots;
  const registration = yield* makeConnectionRegistration;
  return Effect.fnUntraced(function* (attempt: SetupAttempt) {
    const { request } = attempt;
    yield* admission.admit;
    const bound: SetupDeadline = snapshots.enabled
      ? yield* setupDeadline
      : (effect) => effect;
    const principal = yield* bound(
      auth.verify(request.token).pipe(Effect.option),
    );
    if (Option.isNone(principal)) {
      yield* logSessionClose("upgrade", SESSION_REVOKED);
      yield* bound(
        request.upgrade((socket) => {
          socket.once("close", heartbeat.addUnsafe(socket));
          socket.close(SESSION_REVOKED.code, SESSION_REVOKED.reason);
        }),
      );
      return;
    }
    yield* slots
      .take(identityKey(principal.value.applicationId, principal.value.userId))
      .pipe(
        Effect.map((release) => {
          attempt.giveSlot = release;
        }),
        Effect.uninterruptible,
      );
    yield* bound(
      request.upgrade((socket) => {
        attempt.record = registration.create(
          socket,
          principal.value,
          attempt.giveSlot!,
        );
      }),
    );
    yield* bound(registration.register(attempt.record!)).pipe(
      Effect.annotateLogs(connectionAnnotations(attempt.record!)),
    );
    attempt.complete = true;
  });
});

export class ConnectionSetup extends Context.Service<
  ConnectionSetup,
  {
    accept(request: PendingUpgrade): Effect.Effect<void>;
  }
>()("@kithwire/gateway/ws/ConnectionSetup") {
  static readonly layer = Layer.effect(
    ConnectionSetup,
    Effect.gen(function* () {
      const metrics = yield* Metrics;
      const admitted = yield* makeAdmittedSetup;
      return ConnectionSetup.of({
        accept: (request) =>
          Effect.suspend(() => {
            const attempt = new SetupAttempt(request, metrics);
            return admitted(attempt).pipe(
              Effect.scoped,
              Effect.catchTags({
                SetupRateReached: () => attempt.refused("setup_rate"),
                SetupLimitReached: () => attempt.refused("setup_limit"),
                ConnectionLimitReached: () =>
                  attempt.refused("user_limit", 429),
                ServerStopping: () => attempt.refused("stopping"),
                SetupTimedOut: () => attempt.timedOut(),
              }),
              Effect.catchDefect((defect) => attempt.failed(defect)),
              Effect.ensuring(Effect.sync(() => attempt.release())),
            );
          }),
      });
    }),
  );
}
