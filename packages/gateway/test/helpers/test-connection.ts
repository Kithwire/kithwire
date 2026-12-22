import type { ServerFrame } from "@kithwire/chat-core";
import { SessionRepository } from "../../src/db/sessions";
import { IdentityRepository } from "../../src/db/identities";
import { Clock, Effect, Queue } from "effect";
import { TestClock } from "effect/testing";
import type { Connection } from "../../src/ws/connection";

// An in-memory connection: `frames` is everything it was sent, in order, and
// `next` waits for the frame after the ones already taken.
export interface TestConnection extends Connection {
  readonly frames: ReadonlyArray<ServerFrame>;
  readonly closes: ReadonlyArray<{ code: number; reason: string }>;
  readonly next: Effect.Effect<ServerFrame>;
}

export const makeTestConnection = (userId: string) =>
  Effect.gen(function* () {
    const identities = yield* IdentityRepository;
    const sessions = yield* SessionRepository;
    yield* identities.upsertUser("default", userId, {});
    const principal = yield* sessions.issue(
      "default",
      userId,
      "test",
      Math.floor((yield* Clock.currentTimeMillis) / 1000) * 1000 + 3600000,
    );
    const frames: Array<ServerFrame> = [];
    const closes: Array<{ code: number; reason: string }> = [];
    const arrivals = yield* Queue.unbounded<ServerFrame>();
    const send = (frame: ServerFrame) =>
      Effect.sync(() => {
        frames.push(frame);
        Queue.offerUnsafe(arrivals, frame);
      });
    return {
      id: crypto.randomUUID(),
      userId,
      principal,
      frames,
      closes,
      next: Queue.take(arrivals),
      send,
      sendEncoded: ({ frame }) => send(frame),
      close: (code, reason) =>
        Effect.sync(() => {
          closes.push({ code, reason });
        }),
    } satisfies TestConnection;
  });

export const framesOfType = <Type extends ServerFrame["type"]>(
  connection: TestConnection,
  type: Type,
) =>
  connection.frames.filter(
    (frame): frame is Extract<ServerFrame, { type: Type }> =>
      frame.type === type,
  );

// Consumes arrivals up to the next frame of this type matching the predicate.
// The queue retains frames sent before the waiter starts. Only the wait uses
// live time: service timers remain controlled by TestClock.
export const nextFrameOfType = <Type extends ServerFrame["type"]>(
  connection: TestConnection,
  type: Type,
  matches: (frame: Extract<ServerFrame, { type: Type }>) => boolean = () =>
    true,
) =>
  TestClock.withLive(
    Effect.gen(function* () {
      while (true) {
        const frame = yield* connection.next;
        if (
          frame.type === type &&
          matches(frame as Extract<ServerFrame, { type: Type }>)
        )
          return frame as Extract<ServerFrame, { type: Type }>;
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: "2 seconds",
        orElse: () =>
          Effect.die(
            new Error(`Timed out waiting for ${type} on ${connection.userId}`),
          ),
      }),
    ),
  );
