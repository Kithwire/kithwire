import { assert, beforeAll, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { SessionAuth } from "../src/auth/session-auth";
import { ParticipantRepository } from "../src/db/participants";
import { ConnectionSetup } from "../src/ws/connection-setup";
import { ConnectionSlots } from "../src/ws/connection-slots";
import { Connections } from "../src/ws/connections";
import { SocketRuntime } from "../src/ws/socket-runtime";
import { resetDatabase } from "./helpers/database";
import { generateTestJWT } from "./helpers/jwt";
import { RecordSocket } from "./helpers/record-socket";
import { recordServices } from "./helpers/record-services";

let token: string;
beforeAll(async () => {
  await resetDatabase();
  token = await generateTestJWT("record-deadline");
});
for (const phase of ["authentication", "memberships"] as const) {
  it.effect(
    `record deadline during ${phase} releases setup and uses the existing response`,
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const blocked = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Effect.never),
        );
        const auth = yield* SessionAuth;
        const participants = yield* ParticipantRepository;
        const setup = yield* ConnectionSetup.pipe(
          Effect.provide(
            ConnectionSetup.layer.pipe(
              Layer.provide(
                Layer.succeed(SessionAuth, {
                  ...auth,
                  verify: (value) =>
                    phase === "authentication" ? blocked : auth.verify(value),
                }),
              ),
              Layer.provide(
                Layer.succeed(ParticipantRepository, {
                  ...participants,
                  getUserMemberships: (user, app) =>
                    participants
                      .getUserMemberships(user, app)
                      .pipe(Effect.andThen(blocked)),
                }),
              ),
            ),
          ),
        );
        const socket = new RecordSocket();
        const responses: Array<{ status: number; retry: boolean }> = [];
        const runtime = yield* SocketRuntime;
        const fiber = runtime.run(
          setup.accept({
            token,
            upgrade: (opened) => Effect.sync(() => opened(socket)),
            refuse: (status, retry = false) => {
              responses.push({ status, retry });
            },
          }),
        );
        yield* Deferred.await(entered);
        yield* TestClock.adjust("30 seconds");
        yield* Fiber.join(fiber);
        assert.deepStrictEqual(
          responses,
          phase === "authentication" ? [{ status: 503, retry: true }] : [],
        );
        assert.deepStrictEqual(
          socket.closes,
          phase === "memberships"
            ? [{ code: 1011, reason: "Connection setup timed out" }]
            : [],
        );
        assert.strictEqual(yield* (yield* Connections).totalConnections, 0);
        assert.strictEqual(yield* runtime.size, 0);
        yield* (yield* ConnectionSlots).awaitReleased;
        socket.peerClose();
      }).pipe(Effect.provide(Layer.fresh(recordServices))),
  );
}
