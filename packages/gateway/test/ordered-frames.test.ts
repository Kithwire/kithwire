import { GcraLimiter } from "../src/rate-limit/limiter";
import { requireWithinRateLimit } from "../src/ws/handlers/guards";
import { assert, it } from "@effect/vitest";
import type { StreamKind } from "@kithwire/chat-core";
import { Deferred, Effect, Fiber } from "effect";
import { OrderedFrames } from "../src/ws/ordered-frames";

const update = (
  text: string,
  kind: StreamKind = "text",
  stream = "one",
  channel = "channel",
) => ({
  type: "stream.update" as const,
  channel_id: channel,
  stream_id: stream,
  kind,
  text,
});
const end = {
  type: "stream.end" as const,
  channel_id: "channel",
  stream_id: "one",
  status: "cancelled" as const,
};

const heldQueue = Effect.fnUntraced(function* () {
  const coalesced: StreamKind[] = [];
  const delivered: string[] = [];
  const queue = new OrderedFrames((kind) => coalesced.push(kind));
  const release = yield* Deferred.make<void>();
  const first = yield* queue
    .run(
      update("running"),
      Deferred.await(release).pipe(
        Effect.andThen(
          Effect.sync(() => {
            delivered.push("running");
          }),
        ),
      ),
    )
    .pipe(Effect.forkScoped({ startImmediately: true }));
  const send = (
    frame: ReturnType<typeof update> | typeof end,
    label = frame.type === "stream.update" ? frame.text : "end",
  ) =>
    queue.run(
      frame,
      Effect.sync(() => {
        delivered.push(label);
      }),
    );
  return { queue, release, first, coalesced, delivered, send };
});

it.effect(
  "releases superseded waiting work immediately and keeps running work",
  () =>
    Effect.gen(function* () {
      const q = yield* heldQueue();
      const old = yield* q
        .send(update("old"))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      const latest = yield* q
        .send(update("latest"))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Fiber.join(old);
      assert.deepStrictEqual(q.delivered, []);
      assert.deepStrictEqual(q.coalesced, ["text"]);
      yield* Deferred.succeed(q.release, undefined);
      yield* Fiber.join(latest);
      assert.deepStrictEqual(q.delivered, ["running", "latest"]);
    }),
);

it.effect(
  "keeps channel, stream and Kind independent and seals snapshots at an end",
  () =>
    Effect.gen(function* () {
      const q = yield* heldQueue();
      const frames = [
        update("before"),
        update("other stream", "text", "two"),
        update("other channel", "text", "one", "elsewhere"),
        update("reason", "reasoning"),
        end,
        update("after"),
        update("new after"),
      ];
      const fibers = yield* Effect.forEach(frames, (frame) =>
        q.send(frame).pipe(Effect.forkScoped({ startImmediately: true })),
      );
      yield* Deferred.succeed(q.release, undefined);
      yield* Effect.forEach(fibers, Fiber.join);
      assert.deepStrictEqual(q.delivered, [
        "running",
        "before",
        "other stream",
        "other channel",
        "reason",
        "end",
        "new after",
      ]);
      assert.deepStrictEqual(q.coalesced, ["text"]);
    }),
);

it.effect("delivers every snapshot when unloaded", () =>
  Effect.gen(function* () {
    const delivered: string[] = [];
    const queue = new OrderedFrames(() =>
      assert.fail("unloaded frame coalesced"),
    );
    for (const text of ["one", "two", "three"]) {
      yield* queue.run(
        update(text),
        Effect.sync(() => {
          delivered.push(text);
        }),
      );
    }
    assert.deepStrictEqual(delivered, ["one", "two", "three"]);
  }),
);

it.effect(
  "removes interrupted waiting work and starts the next frame after an interrupted handler",
  () =>
    Effect.gen(function* () {
      const q = yield* heldQueue();
      const waiting = yield* q
        .send(update("cancelled"))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Fiber.interrupt(waiting);
      const next = yield* q
        .send(update("next"))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Fiber.interrupt(q.first);
      yield* Fiber.join(next);
      assert.deepStrictEqual(q.delivered, ["next"]);
      assert.deepStrictEqual(q.coalesced, []);
    }),
);

it.effect(
  "spends GCRA only for work that runs and preserves 4029 for excess running frames",
  () =>
    Effect.gen(function* () {
      const q = yield* heldQueue();
      const limiter = new GcraLimiter(2, 1000);
      const handle = Effect.suspend(() =>
        requireWithinRateLimit(
          Effect.succeed(limiter.allow("sender", 0)),
          "rate",
        ),
      );
      const fibers = [];
      for (let n = 0; n < 20; n++) {
        fibers.push(
          yield* q.queue
            .run(update(String(n)), handle)
            .pipe(Effect.forkScoped({ startImmediately: true })),
        );
      }
      yield* Deferred.succeed(q.release, undefined);
      yield* Effect.forEach(fibers, Fiber.join);
      yield* q.queue.run(end, handle);
      const refused = yield* q.queue
        .run(update("excess"), handle)
        .pipe(Effect.flip);
      assert.strictEqual(refused.code, 4029);
      assert.strictEqual(refused.ref, "rate");
      assert.strictEqual(q.coalesced.length, 19);
    }),
);
