import { AuthorizationSnapshots } from "../src/auth/authorization-snapshots";
import { RevokedSessions } from "../src/auth/revoked-sessions";
import type { ServerFrame } from "@kithwire/chat-core";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";
import { Access } from "../src/auth/access";
import { AuthorizationGenerations } from "../src/ws/authorization-generations";
import { makeBroadcastDelivery } from "../src/ws/broadcast-delivery";
import { ConnectionRegistry } from "../src/ws/connection-registry";
import { captureLogs } from "./helpers/effect-logs";
import {
  CHANNEL_READ,
  type DeliveryFixture,
  deliveryFixture as baseDeliveryFixture,
} from "./helpers/delivery-fixture";

// The channel's reads `which` picks (by count) land after a control change
// invalidated its authorization.
const invalidateChannelReads = (
  fixture: DeliveryFixture,
  generations: AuthorizationGenerations,
  which: (read: number) => boolean = () => true,
) =>
  fixture.before(CHANNEL_READ, (read) =>
    which(fixture.snapshots === "on" ? Math.ceil(read / 2) : read)
      ? Effect.sync(() => {
          generations.invalidate(fixture.app.id, fixture.channels[0]!.id);
        })
      : Effect.void,
  );
const runtimeFor = (
  fixture: DeliveryFixture,
  limits = { keys: 256, recipients: 65536 },
) =>
  Effect.gen(function* () {
    const registry = new ConnectionRegistry();
    const snapshots = yield* AuthorizationSnapshots;
    const revoked = yield* RevokedSessions;
    const generations = new AuthorizationGenerations(
      registry,
      snapshots.invalidate,
    );
    const delivery = yield* makeBroadcastDelivery(
      registry,
      yield* Access,
      generations,
      limits,
    );
    const recovery = {
      stats: delivery.recoveryStats,
      prune: () => delivery.pruneRecovery,
    };
    const recipients = fixture.principals.map((_, i) =>
      fixture.makeConnection(i),
    );
    for (const recipient of recipients) {
      revoked.trust(recipient.connection.principal);
      registry.add(recipient.connection, [fixture.channels[0]!.id]);
      generations.add(recipient.connection);
    }
    yield* fixture.attachNotifications({
      affected: (revocation) =>
        Effect.sync(() => registry.affected(revocation)),
      invalidateAuthorization: (app, id) =>
        Effect.sync(() => generations.invalidate(app, id)),
    });
    return { registry, generations, recovery, delivery, recipients };
  });
const stateFramesOf = (channel: string): ServerFrame[] => [
  {
    type: "participant.joined",
    channel_id: channel,
    user_id: "subject",
    role: "member",
    joined_at: "2026-10-03T00:00:00.000Z",
    metadata: {},
  },
  { type: "participant.left", channel_id: channel, user_id: "subject" },
  {
    type: "participant.updated",
    channel_id: channel,
    user_id: "subject",
    role: "moderator",
    joined_at: "2026-10-03T00:00:00.000Z",
    metadata: {},
  },
  {
    type: "read.updated",
    channel_id: channel,
    user_id: "subject",
    last_read_msg_id: 42,
  },
  {
    type: "typing.update",
    channel_id: channel,
    user_id: "subject",
    is_typing: false,
  },
  { type: "presence.update", user_id: "subject", status: "offline" },
];

describe.each(["off", "on"] as const)("state delivery (%s)", (snapshots) => {
  const deliveryFixture = (users: number, channels = 1) =>
    baseDeliveryFixture(users, channels, { snapshots, notifications: true });
  it.effect.each(
    stateFramesOf("").map((frame, index) => ({ type: frame.type, index })),
  )(
    "retries a twice-fenced $type after the scope stabilizes without reconnecting",
    ({ index }) => {
      const fixture = deliveryFixture(2);
      const channel = fixture.channels[0]!.id;
      const frame = stateFramesOf(channel)[index]!;
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        invalidateChannelReads(fixture, generations, (read) => read <= 2);
        yield* delivery.broadcastToChannel(channel, frame);
        assert.isTrue(
          recipients.every(
            (r) => r.frames.length === 0 && r.closes.length === 0,
          ),
        );
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 1,
          recipients: 2,
        });
        yield* TestClock.adjust(200);
        yield* fixture.idle;
        assert.isTrue(
          recipients.every(
            (r) =>
              r.frames.length === 1 &&
              r.frames[0] === frame &&
              r.closes.length === 0,
          ),
        );
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
        assert.strictEqual(
          fixture.statements.length,
          snapshots === "on" ? 8 : 6,
        );
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect.each([
    "newer read",
    "typing restarted",
    "presence online",
  ] as const)(
    "cancels an older queued/inflight state before its writer when %s arrives",
    (change) => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      const old: ServerFrame =
        change === "newer read"
          ? stateFrames[3]!
          : change === "typing restarted"
            ? stateFrames[4]!
            : stateFrames[5]!;
      const latest: ServerFrame =
        change === "newer read"
          ? {
              type: "read.updated",
              channel_id: channel,
              user_id: "subject",
              last_read_msg_id: 99,
            }
          : change === "typing restarted"
            ? {
                type: "typing.update",
                channel_id: channel,
                user_id: "subject",
                is_typing: true,
              }
            : {
                type: "presence.update",
                user_id: "subject",
                status: "online",
              };
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        const retryStarted = yield* Deferred.make<void>();
        const retryRelease = yield* Deferred.make<void>();
        const initialReads = snapshots === "on" ? 4 : 2;
        fixture.before(CHANNEL_READ, (read) =>
          read <= initialReads
            ? Effect.sync(() => {
                generations.invalidate(fixture.app.id, channel);
              })
            : read === initialReads + 1
              ? Deferred.succeed(retryStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(retryRelease)),
                )
              : Effect.void,
        );
        yield* delivery.broadcastToChannel(channel, old);
        yield* TestClock.adjust(200);
        yield* Deferred.await(retryStarted);
        yield* delivery.broadcastToChannel(channel, latest);
        yield* Deferred.succeed(retryRelease, undefined);
        yield* fixture.idle;
        assert.deepStrictEqual(recipients[0]!.frames, [latest]);
        assert.lengthOf(recipients[0]!.closes, 0);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "fresh retry denies revoked, disabled, removed and policy-denied recipients",
    () => {
      const fixture = deliveryFixture(4);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        invalidateChannelReads(fixture, generations, (read) => read <= 2);
        yield* delivery.broadcastToChannel(channel, stateFrames[3]!);
        yield* fixture.revokeSession(0);
        yield* fixture.disableUser(1);
        yield* fixture.removeMember(2);
        yield* fixture.setPolicy({
          preset: "collaborative",
          deny: { member: ["channel.read"] },
        });
        yield* TestClock.adjust(200);
        yield* fixture.idle;
        assert.isTrue(recipients.every((r) => r.frames.length === 0));
        assert.deepStrictEqual(
          recipients.map((r) => r.closes),
          [[4001], [4001], [], []],
        );
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "preserves missing join intent only for unattempted recipients when a newer role supersedes it",
    () => {
      const fixture = deliveryFixture(9);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        const writersStarted = yield* Deferred.make<void>();
        const writersRelease = yield* Deferred.make<void>();
        const retryStarted = yield* Deferred.make<void>();
        const retryRelease = yield* Deferred.make<void>();
        let started = 0;
        for (const recipient of recipients.slice(0, 8)) {
          const send = recipient.connection.send;
          recipient.connection.send = (frame) =>
            frame.type === "participant.joined"
              ? Effect.sync(() => ++started).pipe(
                  Effect.andThen((count) =>
                    count === 8
                      ? Deferred.succeed(writersStarted, undefined)
                      : Effect.void,
                  ),
                  Effect.andThen(Deferred.await(writersRelease)),
                  Effect.andThen(send(frame)),
                )
              : send(frame);
        }
        fixture.before(CHANNEL_READ, (read) =>
          read === 2
            ? Deferred.succeed(retryStarted, undefined).pipe(
                Effect.andThen(Deferred.await(retryRelease)),
              )
            : Effect.void,
        );
        const original = {
          type: "participant.joined",
          channel_id: channel,
          user_id: "subject",
          role: "old",
          joined_at: "2026-10-03T00:00:00.000Z",
          metadata: {},
        } as const;
        const latest = {
          type: "participant.updated",
          channel_id: channel,
          user_id: "subject",
          role: "new",
          joined_at: "2026-10-03T00:00:00.000Z",
          metadata: {},
        } as const;
        const initial = yield* Effect.forkChild(
          delivery.broadcastToChannel(channel, original),
        );
        yield* Deferred.await(writersStarted);
        generations.invalidate(fixture.app.id, channel);
        yield* Deferred.succeed(writersRelease, undefined);
        yield* Deferred.await(retryStarted);
        yield* delivery.broadcastToChannel(channel, latest);
        yield* Deferred.succeed(retryRelease, undefined);
        yield* Fiber.join(initial);
        yield* fixture.idle;
        assert.isTrue(
          recipients
            .slice(0, 8)
            .every(
              (r) =>
                r.frames.length === 2 &&
                r.frames[0] === original &&
                r.frames[1] === latest,
            ),
        );
        assert.deepStrictEqual(recipients[8]!.frames, [
          { ...latest, type: "participant.joined" },
        ]);
        assert.isTrue(recipients.every((r) => r.closes.length === 0));
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "a newer left cancels an undelivered joined without emitting a fake join",
    () => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        invalidateChannelReads(fixture, generations, (read) => read <= 2);
        yield* delivery.broadcastToChannel(channel, stateFrames[0]!);
        yield* delivery.broadcastToChannel(channel, stateFrames[1]!);
        yield* TestClock.adjust(200);
        yield* fixture.idle;
        assert.deepStrictEqual(recipients[0]!.frames, [stateFrames[1]]);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect.each(["keys", "recipients"] as const)(
    "bounds %s and releases canceled capacity waiters and disconnected scopes",
    (bound) => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, registry, delivery, recovery, recipients } =
          yield* runtimeFor(fixture, {
            keys: bound === "keys" ? 1 : 2,
            recipients: 1,
          });
        invalidateChannelReads(fixture, generations);
        yield* delivery.broadcastToChannel(channel, stateFrames[3]!);
        const blocked = yield* Effect.forkChild(
          delivery.broadcastToChannel(channel, {
            ...stateFrames[3]!,
            user_id: "other",
          } as ServerFrame),
        );
        yield* fixture.idle;
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: bound === "keys" ? 1 : 2,
          recipients: 1,
        });
        yield* Fiber.interrupt(blocked);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 1,
          recipients: 1,
        });
        const heard = registry.channelsOf(recipients[0]!.connection);
        registry.remove(recipients[0]!.connection);
        generations.remove(recipients[0]!.connection, heard);
        yield* recovery.prune();
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "retains terminal state through prolonged control churn until a fresh retry succeeds",
    () => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        let unstable = true;
        let reads = 0;
        fixture.before(CHANNEL_READ, () =>
          Effect.sync(() => {
            reads++;
            if (unstable) generations.invalidate(fixture.app.id, channel);
          }),
        );
        yield* delivery.broadcastToChannel(channel, stateFrames[4]!);
        for (const elapsed of [200, 400, 800, 1100, 1100, 1100]) {
          yield* TestClock.adjust(elapsed);
          yield* fixture.idle;
          assert.deepStrictEqual(yield* recovery.stats, {
            keys: 1,
            recipients: 1,
          });
          assert.lengthOf(recipients[0]!.frames, 0);
          assert.lengthOf(recipients[0]!.closes, 0);
        }
        assert.isAtLeast(reads, 10);
        unstable = false;
        yield* TestClock.adjust(1100);
        yield* fixture.idle;
        assert.deepStrictEqual(recipients[0]!.frames, [stateFrames[4]]);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
        assert.strictEqual(
          fixture.statements.length,
          snapshots === "on" ? reads + Math.ceil(reads / 2) : reads * 2,
        );
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "never retries an attempted failing writer and continues healthy queued recipients",
    () => {
      const fixture = deliveryFixture(2);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        let attempts = 0;
        recipients[0]!.connection.send = () =>
          Effect.sync(() => attempts++).pipe(
            Effect.andThen(Effect.die(new Error("writer failed"))),
          );
        invalidateChannelReads(fixture, generations, (read) => read <= 2);
        yield* delivery.broadcastToChannel(channel, stateFrames[3]!);
        yield* TestClock.adjust(200);
        yield* fixture.idle;
        yield* TestClock.adjust(2000);
        yield* fixture.idle;
        assert.strictEqual(attempts, 1);
        assert.deepStrictEqual(recipients[1]!.frames, [stateFrames[3]]);
        assert.isTrue(recipients.every((r) => r.closes.length === 0));
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
        assert.isTrue(
          logs.entries.some(
            (e) => e.message === "Socket recipient delivery failed",
          ),
        );
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "admission backpressure drains every recipient in bounded chunks without duplicate writes",
    () => {
      const fixture = deliveryFixture(3);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture, { keys: 1, recipients: 1 });
        invalidateChannelReads(fixture, generations, (read) => read <= 2);
        const initial = yield* Effect.forkChild(
          delivery.broadcastToChannel(channel, stateFrames[3]!),
        );
        yield* fixture.idle;
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 1,
          recipients: 1,
        });
        for (let i = 0; i < 3; i++) {
          yield* TestClock.adjust(200);
          yield* fixture.idle;
          assert.isAtMost((yield* recovery.stats).recipients, 1);
        }
        yield* Fiber.join(initial);
        assert.isTrue(
          recipients.every(
            (r) =>
              r.frames.length === 1 &&
              r.frames[0] === stateFrames[3] &&
              r.closes.length === 0,
          ),
        );
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "preserves missing joins for candidates waiting behind a full recipient budget",
    () => {
      const fixture = deliveryFixture(3);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture, { keys: 1, recipients: 1 });
        invalidateChannelReads(fixture, generations, (read) => read <= 2);
        const initial = yield* Effect.forkChild(
          delivery.broadcastToChannel(channel, stateFrames[0]!),
        );
        yield* fixture.idle;
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 1,
          recipients: 1,
        });
        const latest = { ...stateFrames[2]!, role: "latest" } as ServerFrame;
        yield* delivery.broadcastToChannel(channel, latest);
        yield* Fiber.join(initial);
        assert.isTrue(
          recipients.every(
            (r) =>
              r.frames.length === 1 &&
              r.frames[0]!.type === "participant.joined" &&
              "role" in r.frames[0]! &&
              r.frames[0]!.role === "latest",
          ),
        );
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "clears missing join intent when a later left supersedes a queued updated",
    () => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        invalidateChannelReads(fixture, generations, (read) => read <= 4);
        yield* delivery.broadcastToChannel(channel, stateFrames[0]!);
        yield* delivery.broadcastToChannel(channel, stateFrames[2]!);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 1,
          recipients: 1,
        });
        yield* delivery.broadcastToChannel(channel, stateFrames[1]!);
        yield* TestClock.adjust(200);
        yield* fixture.idle;
        assert.deepStrictEqual(recipients[0]!.frames, [stateFrames[1]]);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect.each(["keys", "recipients"] as const)(
    "disconnect wakes a caller waiting for %s capacity",
    (bound) => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, registry, delivery, recovery, recipients } =
          yield* runtimeFor(fixture, {
            keys: bound === "keys" ? 1 : 2,
            recipients: 1,
          });
        invalidateChannelReads(fixture, generations);
        yield* delivery.broadcastToChannel(channel, stateFrames[3]!);
        const blocked = yield* Effect.forkChild(
          delivery.broadcastToChannel(channel, {
            ...stateFrames[3]!,
            user_id: "other",
          } as ServerFrame),
        );
        yield* fixture.idle;
        const heard = registry.channelsOf(recipients[0]!.connection);
        registry.remove(recipients[0]!.connection);
        generations.remove(recipients[0]!.connection, heard);
        yield* recovery.prune();
        yield* Fiber.join(blocked);
        assert.deepStrictEqual(recipients[0]!.frames, []);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "timeout retains only writers that never started, without duplicating attempted writes",
    () => {
      const fixture = deliveryFixture(9);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture);
        const writersStarted = yield* Deferred.make<void>();
        const blockedWrite = yield* Deferred.make<void>();
        const attempts = Array.from({ length: 9 }, () => 0);
        for (const [i, recipient] of recipients.entries()) {
          const send = recipient.connection.send;
          recipient.connection.send = (frame) =>
            Effect.sync(() => ++attempts[i]!).pipe(
              Effect.andThen(() =>
                i < 8
                  ? Effect.gen(function* () {
                      if (attempts.slice(0, 8).every((n) => n === 1))
                        yield* Deferred.succeed(writersStarted, undefined);
                      yield* Deferred.await(blockedWrite);
                    })
                  : send(frame),
              ),
            );
        }
        invalidateChannelReads(fixture, generations, (read) => read <= 2);
        yield* delivery.broadcastToChannel(channel, stateFrames[3]!);
        yield* TestClock.adjust(200);
        yield* Deferred.await(writersStarted);
        yield* TestClock.adjust(10000);
        yield* fixture.idle;
        assert.deepStrictEqual(attempts, [1, 1, 1, 1, 1, 1, 1, 1, 0]);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 1,
          recipients: 1,
        });
        yield* TestClock.adjust(300);
        yield* fixture.idle;
        assert.deepStrictEqual(attempts, [1, 1, 1, 1, 1, 1, 1, 1, 1]);
        assert.deepStrictEqual(recipients[8]!.frames, [stateFrames[3]]);
        assert.isTrue(recipients.every((r) => r.closes.length === 0));
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
        assert.isTrue(
          logs.entries.some(
            (e) => e.message === "Socket state retry timed out",
          ),
        );
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect.each(["keys", "recipients"] as const)(
    "scoped shutdown interrupts a caller blocked on %s capacity and clears retained work",
    (bound) => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const scope = yield* Scope.make();
        const { generations, delivery, recovery, recipients } =
          yield* Scope.provide(
            runtimeFor(fixture, {
              keys: bound === "keys" ? 1 : 2,
              recipients: 1,
            }),
            scope,
          );
        invalidateChannelReads(fixture, generations);
        yield* delivery.broadcastToChannel(channel, stateFrames[3]!);
        const waiting = yield* Scope.provide(
          delivery
            .broadcastToChannel(channel, {
              ...stateFrames[3]!,
              user_id: "other",
            } as ServerFrame)
            .pipe(Effect.forkScoped),
          scope,
        );
        yield* fixture.idle;
        assert.strictEqual((yield* recovery.stats).recipients, 1);
        yield* Scope.close(scope, Exit.void);
        assert.isTrue(Exit.isFailure(yield* Fiber.await(waiting)));
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
        assert.deepStrictEqual(recipients[0]!.frames, []);
        yield* TestClock.adjust(2000);
        yield* fixture.idle;
        assert.deepStrictEqual(recipients[0]!.frames, []);
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "a newer typing stop fences an older start blocked in its authorization query",
    () => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { delivery, recovery, recipients } = yield* runtimeFor(fixture);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        fixture.before(CHANNEL_READ, (read) =>
          read === 1
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
              )
            : Effect.void,
        );
        const old = yield* Effect.forkChild(
          delivery.broadcastToChannel(channel, {
            type: "typing.update",
            channel_id: channel,
            user_id: "subject",
            is_typing: true,
          }),
        );
        yield* Deferred.await(started);
        yield* delivery.broadcastToChannel(channel, stateFrames[4]!);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(old);
        assert.deepStrictEqual(recipients[0]!.frames, [stateFrames[4]]);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 0,
          recipients: 0,
        });
        assert.lengthOf(recipients[0]!.closes, 0);
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "a new transient typing key drops immediately while retained-state key capacity is full",
    () => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const stateFrames = stateFramesOf(channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { generations, delivery, recovery, recipients } =
          yield* runtimeFor(fixture, { keys: 1, recipients: 1 });
        let reads = 0;
        fixture.before(CHANNEL_READ, () =>
          Effect.sync(() => {
            reads++;
            generations.invalidate(fixture.app.id, channel);
          }),
        );
        yield* delivery.broadcastToChannel(channel, stateFrames[3]!);
        yield* delivery.broadcastToChannel(channel, {
          type: "typing.update",
          channel_id: channel,
          user_id: "subject",
          is_typing: true,
        });
        assert.strictEqual(reads, snapshots === "on" ? 4 : 2);
        assert.deepStrictEqual(yield* recovery.stats, {
          keys: 1,
          recipients: 1,
        });
        assert.deepStrictEqual(recipients[0]!.frames, []);
        assert.lengthOf(recipients[0]!.closes, 0);
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
});
