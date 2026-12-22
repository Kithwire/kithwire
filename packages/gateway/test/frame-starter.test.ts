import { Metrics } from "../src/observability/metrics";
import { assert, beforeAll, layer } from "@effect/vitest";
import { Deferred, Effect, Layer } from "effect";
import { Access } from "../src/auth/access";
import { registerTestRecord } from "./helpers/registered-record";
import { recordServices } from "./helpers/record-services";
import type { TestConnection } from "./helpers/test-connection";
import { FrameHandlers } from "../src/ws/frame-handlers";
import { resetDatabase } from "./helpers/database";
import { makeTestConnection } from "./helpers/test-connection";

const FRAME_DEADLINE = "10 seconds";
const realServices = recordServices;

const CHANNEL_ID = crypto.randomUUID();

// Every frame is authorized at once, without a database read, so a frame that
// is not held back runs to its handler as soon as it is started.
const allowEverything = Layer.effect(
  Access,
  Effect.gen(function* () {
    const access = yield* Access;
    return Access.of({ ...access, require: () => Effect.succeed([]) });
  }),
);

// Frame handlers and authorization overrides for real record registration.
const handlersWith = (
  overrides: (
    handlers: FrameHandlers["Service"],
  ) => Partial<FrameHandlers["Service"]>,
) =>
  Layer.effect(
    FrameHandlers,
    Effect.gen(function* () {
      const handlers = yield* FrameHandlers;
      return FrameHandlers.of({ ...handlers, ...overrides(handlers) });
    }),
  ).pipe(Layer.provideMerge(allowEverything));

const openWith = (
  connection: TestConnection,
  handlers: ReturnType<typeof handlersWith>,
) => registerTestRecord(connection).pipe(Effect.provide(handlers));

const typing = (type: "typing.start" | "typing.stop", channelId: string) =>
  JSON.stringify({ type, channel_id: channelId });

beforeAll(resetDatabase);

layer(realServices, { timeout: "30 seconds", excludeTestServices: true })(
  "frame starter",
  (it) => {
    it.effect(
      "interrupts a frame still running when its connection closes",
      () =>
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const interrupted = yield* Deferred.make<void>();
          const blocking = handlersWith(() => ({
            "message.send": () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() =>
                  Deferred.succeed(interrupted, undefined),
                ),
              ),
          }));
          const connection = yield* makeTestConnection("closing-user");
          const { receive, close } = yield* openWith(connection, blocking);

          yield* receive(
            JSON.stringify({
              type: "message.send",
              ref: "never-answered",
              channel_id: CHANNEL_ID,
              client_msg_id: crypto.randomUUID(),
              content: "hello",
            }),
          );
          yield* Deferred.await(started).pipe(Effect.timeout(FRAME_DEADLINE));
          yield* close;
          yield* Deferred.await(interrupted).pipe(
            Effect.timeout(FRAME_DEADLINE),
          );

          assert.isTrue(yield* Deferred.isDone(interrupted));
        }),
    );

    it.effect(
      "coalesces only waiting snapshots, at their newer position, before the end",
      () =>
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const done = yield* Deferred.make<void>();
          const order: string[] = [];
          const recording = handlersWith(() => ({
            "typing.start": () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
              ),
            "typing.stop": () =>
              Effect.sync(() => {
                order.push("stop");
              }),
            "stream.update": (_connection, frame) =>
              Effect.sync(() => {
                order.push(frame.text);
              }),
            "stream.end": () =>
              Effect.sync(() => {
                order.push("end");
              }).pipe(Effect.andThen(Deferred.succeed(done, undefined))),
          }));
          const connection = yield* makeTestConnection("coalesce-user");
          const { receive, close } = yield* openWith(connection, recording);
          yield* receive(typing("typing.start", CHANNEL_ID));
          yield* Deferred.await(started);
          const snapshot = (kind: string, text: string) =>
            JSON.stringify({
              type: "stream.update",
              channel_id: CHANNEL_ID,
              stream_id: CHANNEL_ID,
              kind,
              text,
            });
          for (const kind of ["text", "reasoning", "activity"]) {
            yield* receive(snapshot(kind, "old"));
          }
          yield* receive(typing("typing.stop", CHANNEL_ID));
          for (const kind of ["text", "reasoning", "activity"]) {
            yield* receive(snapshot(kind, kind));
          }
          yield* receive(
            JSON.stringify({
              type: "stream.end",
              channel_id: CHANNEL_ID,
              stream_id: CHANNEL_ID,
              status: "cancelled",
            }),
          );
          yield* Deferred.succeed(release, undefined);
          yield* Deferred.await(done).pipe(Effect.timeout(FRAME_DEADLINE));
          assert.deepStrictEqual(order, [
            "stop",
            "text",
            "reasoning",
            "activity",
            "end",
          ]);
          yield* close;
          const metrics = yield* Metrics;
          const exported = yield* Effect.promise(() =>
            metrics.registry.metrics(),
          );
          for (const kind of ["text", "reasoning", "activity"])
            assert.include(
              exported,
              `kithwire_stream_ingress_coalesced_total{kind="${kind}"} 1`,
            );
        }),
    );

    it.effect(
      "runs the ordered frames of a connection one at a time, in arrival order",
      () =>
        Effect.gen(function* () {
          const firstStarted = yield* Deferred.make<void>();
          const releaseFirst = yield* Deferred.make<void>();
          const secondDone = yield* Deferred.make<void>();
          const order: Array<string> = [];
          const recording = handlersWith(() => ({
            "typing.start": () =>
              Effect.sync(() => order.push("start")).pipe(
                Effect.andThen(Deferred.succeed(firstStarted, undefined)),
                Effect.andThen(Deferred.await(releaseFirst)),
                Effect.andThen(Effect.sync(() => order.push("start done"))),
              ),
            "typing.stop": () =>
              Effect.sync(() => order.push("stop")).pipe(
                Effect.andThen(Deferred.succeed(secondDone, undefined)),
              ),
          }));
          const connection = yield* makeTestConnection("ordered-user");
          const { receive, close } = yield* openWith(connection, recording);

          yield* receive(typing("typing.start", CHANNEL_ID));
          yield* Deferred.await(firstStarted).pipe(
            Effect.timeout(FRAME_DEADLINE),
          );
          yield* receive(typing("typing.stop", CHANNEL_ID));
          assert.deepStrictEqual(order, ["start"]);

          yield* Deferred.succeed(releaseFirst, undefined);
          yield* Deferred.await(secondDone).pipe(
            Effect.timeout(FRAME_DEADLINE),
          );
          assert.deepStrictEqual(order, ["start", "start done", "stop"]);
          yield* close;
        }),
    );
  },
);
