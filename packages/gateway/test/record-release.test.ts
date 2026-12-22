import { assert, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { ConnectionRecord } from "../src/ws/connection-record";
import { OrderedFrames } from "../src/ws/ordered-frames";
import { SocketRuntime } from "../src/ws/socket-runtime";
import { captureLogs } from "./helpers/effect-logs";
import { RecordSocket } from "./helpers/record-socket";

const principal = {
  applicationId: "record-app",
  userId: "record-user",
  sessionId: "record-session",
  expiresAt: Number.MAX_SAFE_INTEGER,
};

it.effect("never starts queued ordered handlers after release", () =>
  Effect.gen(function* () {
    const runtime = yield* SocketRuntime;
    const socket = new RecordSocket();
    const record = new ConnectionRecord(
      "ordered",
      principal,
      socket,
      () => {},
      { runtime, unregister: () => {}, goodbye: () => Effect.void },
    );
    const ordered = new OrderedFrames(() => {});
    const started: string[] = [];
    record.open((text) =>
      ordered.run(
        { type: "typing.start", channel_id: text },
        Effect.sync(() => {
          started.push(text);
        }).pipe(Effect.andThen(Effect.never)),
      ),
    );
    socket.emit("message", "first");
    socket.emit("message", "second");
    socket.emit("message", "third");
    assert.deepStrictEqual(started, ["first"]);
    record.release();
    yield* Effect.yieldNow;
    assert.deepStrictEqual(started, ["first"]);
    assert.strictEqual(yield* runtime.size, 0);
    socket.peerClose();
  }).pipe(Effect.provide(SocketRuntime.layer)),
);

it.effect("logs each background failure with connection annotations", () => {
  const logs = captureLogs();
  return Effect.gen(function* () {
    const runtime = yield* SocketRuntime;
    const socket = new RecordSocket();
    const record = new ConnectionRecord(
      "defects",
      principal,
      socket,
      () => {},
      {
        runtime,
        unregister: () => {},
        goodbye: () => Effect.die(new Error("private goodbye")),
      },
    );
    record.registered = true;
    record.announcePresence(Effect.die(new Error("private presence")));
    record.release();
    yield* Effect.yieldNow;
    const failures = logs.entries.filter((entry) => entry.cause);
    assert.lengthOf(failures, 2);
    for (const failure of failures) {
      assert.strictEqual(failure.level, "Error");
      assert.deepStrictEqual(failure.annotations, {
        connId: "defects",
        userId: principal.userId,
        applicationId: principal.applicationId,
      });
      assert.notInclude(failure.message, "private");
    }
    assert.lengthOf(
      logs.entries.filter((entry) => entry.message === "WebSocket closed"),
      1,
    );
    socket.peerClose();
  }).pipe(Effect.provide(SocketRuntime.layer), Effect.provide(logs.layer));
});

it.effect(
  "logs every runtime failure, including failures after the first",
  () => {
    const logs = captureLogs();
    return Effect.gen(function* () {
      const runtime = yield* SocketRuntime;
      for (const effect of [
        Effect.fail(new Error("private failure")),
        Effect.die(new Error("private defect")),
      ])
        yield* Fiber.await(runtime.run(effect));
      assert.lengthOf(
        logs.entries.filter((entry) => entry.cause),
        2,
      );
    }).pipe(
      Effect.provide(Layer.fresh(SocketRuntime.layer)),
      Effect.provide(logs.layer),
    );
  },
);
