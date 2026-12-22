import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, PubSub } from "effect";
import { capabilityRefreshLayer } from "../src/ws/capability-refresh";
import { sessionRevocationLayer } from "../src/ws/session-revocation";
import { PgListener, type Notification } from "../src/db/pg-listener";
import { messageNewFrame } from "../src/fanout/message-frames";
import { Connections } from "../src/ws/connections";
import { captureLogs } from "./helpers/effect-logs";
import {
  CHANNEL_READ,
  deliveryFixture as baseDeliveryFixture,
} from "./helpers/delivery-fixture";
import { makeStubListener } from "./helpers/stub-listener";

// Completes `done` at the `count`th run.
const completeAfter = (count: number, done: Deferred.Deferred<void>) => {
  let seen = 0;
  return Effect.suspend(() =>
    ++seen === count
      ? Deferred.succeed(done, undefined).pipe(Effect.asVoid)
      : Effect.void,
  );
};
const liveSessionsLayer = Layer.mergeAll(
  sessionRevocationLayer,
  capabilityRefreshLayer,
);
const listenerFixture = makeStubListener;
const privateMessage = (channel: string) =>
  messageNewFrame(
    {
      id: 42,
      channel_id: channel,
      channel_type: "chat",
      sender_id: "user-0",
      type: "text",
      content: "private preview",
      metadata: {},
      custom_type: null,
      client_msg_id: "private-message",
      parent_id: null,
      created_at: "1970-01-01T00:00:00.000Z",
    },
    { userId: "user-0", nickname: "Sender" },
    [],
  );
const controlNotification = (
  app: string,
  channel_id?: string,
): Notification => ({
  processId: 1,
  channel: "kithwire_control",
  payload: JSON.stringify({ app, channel_id }),
});
describe.each(["off", "on"] as const)("live sessions (%s)", (snapshots) => {
  const deliveryFixture = (users: number) =>
    baseDeliveryFixture(users, 1, { snapshots });
  it.live(
    "a member-join burst refreshes only new subscriptions without another generation bump or existing-member capability frames",
    () => {
      const fixture = deliveryFixture(220);
      const channel = fixture.channels[0]!.id;
      for (const principal of fixture.principals)
        principal.expiresAt = Date.now() + 3600000;
      return Effect.gen(function* () {
        const { notifications, listener } = yield* listenerFixture;
        const connections = yield* Connections;
        const recipients = Array.from({ length: 220 }, (_, i) =>
          fixture.makeConnection(i),
        );
        const initialDone = yield* Deferred.make<void>();
        const joinDone = yield* Deferred.make<void>();
        const initialSeen = completeAfter(200, initialDone);
        const joinSeen = completeAfter(20, joinDone);
        for (const [index, recipient] of recipients.entries()) {
          const send = recipient.connection.send;
          const seen = index < 200 ? initialSeen : joinSeen;
          recipient.connection.send = (frame) =>
            send(frame).pipe(
              Effect.andThen(
                frame.type === "channel.capabilities" ? seen : Effect.void,
              ),
            );
          yield* connections.add(
            recipient.connection,
            index < 200 ? [channel] : [],
          );
        }
        yield* Layer.build(liveSessionsLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        yield* PubSub.publish(
          notifications,
          controlNotification(fixture.app.id),
        );
        yield* Deferred.await(initialDone).pipe(Effect.timeout("1 second"));
        const current = yield* connections.authorizationGuard(fixture.app.id, [
          channel,
        ]);
        for (let index = 200; index < 220; index++)
          yield* connections.addChannelMember(channel, {
            applicationId: fixture.app.id,
            userId: `user-${index}`,
          });
        yield* Deferred.await(joinDone).pipe(Effect.timeout("1 second"));
        assert.isTrue(current.isCurrent(channel, recipients[0]!.connection));
        assert.isTrue(
          recipients.every(
            (r) => r.frames.length === 1 && r.closes.length === 0,
          ),
        );
        // Duplicate membership wake has no work or duplicate capability frame.
        const before = fixture.statements.length;
        yield* connections.addChannelMember(channel, {
          applicationId: fixture.app.id,
          userId: "user-219",
        });
        assert.strictEqual(fixture.statements.length, before);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.live(
    "deduplicates a targeted join refresh when an already-running global job also observes that new subscription",
    () => {
      const fixture = deliveryFixture(3);
      const channel = fixture.channels[0]!.id;
      for (const principal of fixture.principals)
        principal.expiresAt = Date.now() + 3600000;
      return Effect.gen(function* () {
        const { notifications, listener } = yield* listenerFixture;
        const connections = yield* Connections;
        const recipients = Array.from({ length: 3 }, (_, i) =>
          fixture.makeConnection(i),
        );
        for (const [i, recipient] of recipients.entries())
          yield* connections.add(recipient.connection, i < 2 ? [channel] : []);
        const subscriptionsStarted = yield* Deferred.make<void>();
        const subscriptionsRelease = yield* Deferred.make<void>();
        const delivered = yield* Deferred.make<void>();
        const seen = completeAfter(3, delivered);
        for (const recipient of recipients) {
          const send = recipient.connection.send;
          recipient.connection.send = (frame) =>
            send(frame).pipe(Effect.andThen(seen));
        }
        const channelsOf = connections.channelsOf;
        let paused = false;
        connections.channelsOf = (connection) =>
          !paused && connection === recipients[0]!.connection
            ? Effect.sync(() => {
                paused = true;
              }).pipe(
                Effect.andThen(
                  Deferred.succeed(subscriptionsStarted, undefined),
                ),
                Effect.andThen(Deferred.await(subscriptionsRelease)),
                Effect.andThen(channelsOf(connection)),
              )
            : channelsOf(connection);
        let reads = 0;
        fixture.before(CHANNEL_READ, (read) => {
          reads = read;
          return Effect.void;
        });
        yield* Layer.build(liveSessionsLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        yield* PubSub.publish(
          notifications,
          controlNotification(fixture.app.id),
        );
        yield* Deferred.await(subscriptionsStarted).pipe(
          Effect.timeout("1 second"),
        );
        yield* connections.addChannelMember(channel, {
          applicationId: fixture.app.id,
          userId: "user-2",
        });
        yield* Deferred.succeed(subscriptionsRelease, undefined);
        yield* Deferred.await(delivered).pipe(Effect.timeout("1 second"));
        yield* fixture.idle;
        assert.strictEqual(reads, snapshots === "on" ? 1 : 2);
        assert.isTrue(
          recipients.every(
            (r) => r.frames.length === 1 && r.closes.length === 0,
          ),
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
  it.live(
    "does not send pending capabilities to a recovered socket after unregister, and tolerates its later finalizer removal",
    () => {
      const fixture = deliveryFixture(2);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      for (const principal of fixture.principals)
        principal.expiresAt = Date.now() + 3600000;
      return Effect.gen(function* () {
        const { notifications, listener } = yield* listenerFixture;
        const connections = yield* Connections;
        const first = fixture.makeConnection(0);
        const healthy = fixture.makeConnection(1);
        const capabilitiesStarted = yield* Deferred.make<void>();
        const capabilitiesRelease = yield* Deferred.make<void>();
        const healthyReceived = yield* Deferred.make<void>();
        const healthySend = healthy.connection.send;
        healthy.connection.send = (frame) =>
          healthySend(frame).pipe(
            Effect.andThen(
              frame.type === "channel.capabilities"
                ? Deferred.succeed(healthyReceived, undefined)
                : Effect.void,
            ),
          );
        yield* connections.add(first.connection, [channel]);
        yield* connections.add(healthy.connection, [channel]);
        yield* Layer.build(liveSessionsLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        // What each read of the channel's delivery resources does first.
        const reads = [
          connections
            .invalidateAuthorization(fixture.app.id, channel)
            .pipe(Effect.asVoid),
          connections
            .invalidateAuthorization(fixture.app.id, channel)
            .pipe(
              Effect.andThen(
                PubSub.publish(
                  notifications,
                  controlNotification(fixture.app.id),
                ),
              ),
              Effect.andThen(Deferred.await(capabilitiesStarted)),
            ),
          Deferred.succeed(capabilitiesStarted, undefined).pipe(
            Effect.andThen(Deferred.await(capabilitiesRelease)),
          ),
        ];
        if (snapshots === "on") reads.push(reads[0]!, reads[0]!);
        fixture.before(CHANNEL_READ, (read) => reads[read - 1] ?? Effect.void);
        yield* connections
          .broadcastToChannelExcept(channel, "user-1", privateMessage(channel))
          .pipe(Effect.timeout("1 second"));
        assert.deepStrictEqual(first.closes, [1011]);
        assert.strictEqual(yield* connections.totalConnections, 1);
        // The socket's lifecycle finalizer arrives after the recovery removal.
        yield* connections.remove(first.connection);
        assert.strictEqual(yield* connections.totalConnections, 1);
        yield* Deferred.succeed(capabilitiesRelease, undefined);
        yield* Deferred.await(healthyReceived).pipe(Effect.timeout("1 second"));
        assert.lengthOf(first.frames, 0);
        assert.lengthOf(healthy.frames, 1);
        assert.deepStrictEqual(healthy.closes, []);
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.live(
    "refreshes capabilities when the first subscriber joins after its control event was already processed",
    () => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      fixture.principals[0]!.expiresAt = Date.now() + 3600000;
      return Effect.gen(function* () {
        const { notifications, listener } = yield* listenerFixture;
        const connections = yield* Connections;
        const recipient = fixture.makeConnection(0);
        const controlProcessed = yield* Deferred.make<void>();
        const capabilitiesReceived = yield* Deferred.make<void>();
        const invalidate = connections.invalidateAuthorization;
        connections.invalidateAuthorization = (app, channel) =>
          invalidate(app, channel).pipe(
            Effect.tap(() => Deferred.succeed(controlProcessed, undefined)),
          );
        const send = recipient.connection.send;
        recipient.connection.send = (frame) =>
          send(frame).pipe(
            Effect.andThen(
              frame.type === "channel.capabilities" &&
                frame.channel_id === channel &&
                frame.capabilities.includes("channel.read")
                ? Deferred.succeed(capabilitiesReceived, undefined)
                : Effect.void,
            ),
          );
        yield* connections.add(recipient.connection, []);
        yield* Layer.build(liveSessionsLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        fixture.clearStatements();
        yield* PubSub.publish(notifications, {
          processId: 1,
          channel: "kithwire_control",
          payload: JSON.stringify({
            app: fixture.app.id,
            channel_id: channel,
          }),
        });
        yield* Deferred.await(controlProcessed).pipe(
          Effect.timeout("1 second"),
        );
        yield* connections.addChannelMember(channel, {
          applicationId: fixture.app.id,
          userId: "user-0",
        });
        yield* Deferred.await(capabilitiesReceived).pipe(
          Effect.timeout("1 second"),
        );
        assert.strictEqual(fixture.statements.length, 2);
        assert.lengthOf(recipient.frames, 1);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
  it.live(
    "revalidates an allowed generation change for the queued recipient without duplicating attempted mutation writers",
    () => {
      const fixture = deliveryFixture(9);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      for (const principal of fixture.principals)
        principal.expiresAt = Date.now() + 3600000;
      const joined = {
        type: "participant.joined",
        channel_id: channel,
        user_id: "user-8",
        role: "member",
        joined_at: "2026-10-03T00:00:00.000Z",
        metadata: {},
      } as const;
      return Effect.gen(function* () {
        yield* fixture.setAdmin("all", true);
        const { notifications, listener } = yield* listenerFixture;
        const connections = yield* Connections;
        const writerStarted = yield* Deferred.make<void>();
        const writerRelease = yield* Deferred.make<void>();
        const capabilitiesUpdated = yield* Deferred.make<void>();
        const recipients = Array.from({ length: 9 }, (_, n) =>
          fixture.makeConnection(n),
        );
        for (const recipient of recipients.slice(0, 8)) {
          const originalSend = recipient.connection.send;
          recipient.connection.send = (frame) =>
            frame.type === "participant.joined"
              ? Deferred.succeed(writerStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(writerRelease)),
                  Effect.andThen(originalSend(frame)),
                )
              : originalSend(frame);
        }
        const ninth = recipients[8]!;
        const originalSend = ninth.connection.send;
        ninth.connection.send = (frame) =>
          originalSend(frame).pipe(
            Effect.andThen(
              frame.type === "channel.capabilities" &&
                frame.capabilities.includes("channel.read")
                ? Deferred.succeed(capabilitiesUpdated, undefined)
                : Effect.void,
            ),
          );
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        yield* Layer.build(liveSessionsLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        fixture.clearStatements();
        const broadcast = yield* Effect.forkChild(
          connections.broadcastToChannel(channel, joined),
        );
        yield* Deferred.await(writerStarted).pipe(Effect.timeout("1 second"));
        yield* fixture.setAdmin(8, false);
        yield* PubSub.publish(
          notifications,
          controlNotification(fixture.app.id, channel),
        );
        yield* Deferred.await(capabilitiesUpdated).pipe(
          Effect.timeout("1 second"),
        );
        yield* Deferred.succeed(writerRelease, undefined);
        yield* Fiber.join(broadcast);
        assert.isTrue(
          recipients.every(
            (recipient) =>
              recipient.frames.filter(
                (frame) => frame.type === "participant.joined",
              ).length === 1,
          ),
        );
        assert.strictEqual(
          fixture.statements.length,
          snapshots === "on" ? 3 : 6,
        );
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.live.each(["policy denied", "admin demoted"] as const)(
    "does not send a queued private message after processed %s capabilities",
    (change) => {
      const fixture = deliveryFixture(9);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      for (const principal of fixture.principals)
        principal.expiresAt = Date.now() + 3600000;
      return Effect.gen(function* () {
        yield* fixture.setAdmin("all", true);
        if (change === "admin demoted")
          yield* fixture.setPolicy({
            preset: "collaborative",
            deny: { member: ["channel.read"] },
          });
        const { notifications, listener } = yield* listenerFixture;
        const connections = yield* Connections;
        const writerStarted = yield* Deferred.make<void>();
        const writerRelease = yield* Deferred.make<void>();
        const readDenied = yield* Deferred.make<void>();
        const recipients = Array.from({ length: 9 }, (_, n) =>
          fixture.makeConnection(n),
        );
        for (const recipient of recipients.slice(0, 8)) {
          const originalSend = recipient.connection.send;
          recipient.connection.send = (frame) =>
            frame.type === "message.new"
              ? Deferred.succeed(writerStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(writerRelease)),
                  Effect.andThen(originalSend(frame)),
                )
              : originalSend(frame);
        }
        const ninth = recipients[8]!;
        const originalSend = ninth.connection.send;
        ninth.connection.send = (frame) =>
          originalSend(frame).pipe(
            Effect.andThen(
              frame.type === "channel.capabilities" &&
                !frame.capabilities.includes("channel.read")
                ? Deferred.succeed(readDenied, undefined)
                : Effect.void,
            ),
          );
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        yield* Layer.build(liveSessionsLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        const broadcast = yield* Effect.forkChild(
          connections.broadcastToChannel(channel, privateMessage(channel)),
        );
        yield* Deferred.await(writerStarted).pipe(Effect.timeout("1 second"));
        if (change === "policy denied")
          yield* fixture.setPolicy({
            preset: "collaborative",
            deny: { admin: ["channel.read"] },
          });
        else yield* fixture.setAdmin(8, false);
        yield* PubSub.publish(
          notifications,
          controlNotification(
            fixture.app.id,
            change === "admin demoted" ? channel : undefined,
          ),
        );
        yield* Deferred.await(readDenied).pipe(Effect.timeout("1 second"));
        yield* Deferred.succeed(writerRelease, undefined);
        yield* Fiber.join(broadcast);
        assert.isFalse(
          ninth.frames.some((frame) => frame.type === "message.new"),
        );
        assert.isTrue(
          ninth.frames.some(
            (frame) =>
              frame.type === "channel.capabilities" &&
              !frame.capabilities.includes("channel.read"),
          ),
        );
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );

  it.live(
    "invalidates a second control change while previous capability SQL remains blocked and coalesces repeated work",
    () => {
      const fixture = deliveryFixture(9);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      for (const principal of fixture.principals)
        principal.expiresAt = Date.now() + 3600000;
      return Effect.gen(function* () {
        yield* fixture.setAdmin("all", true);
        const { notifications, listener } = yield* listenerFixture;
        const connections = yield* Connections;
        const queryStarted = yield* Deferred.make<void>();
        const queryRelease = yield* Deferred.make<void>();
        const writerStarted = yield* Deferred.make<void>();
        const writerRelease = yield* Deferred.make<void>();
        const changesProcessed = yield* Deferred.make<void>();
        const readDenied = yield* Deferred.make<void>();
        fixture.before(CHANNEL_READ, (read) =>
          read === 1
            ? Deferred.succeed(queryStarted, undefined).pipe(
                Effect.andThen(Deferred.await(queryRelease)),
              )
            : Effect.void,
        );
        const originalInvalidate = connections.invalidateAuthorization;
        let invalidations = 0;
        connections.invalidateAuthorization = (app, channel) =>
          originalInvalidate(app, channel).pipe(
            Effect.tap(() => {
              invalidations++;
              return invalidations === 101
                ? Deferred.succeed(changesProcessed, undefined)
                : Effect.void;
            }),
          );
        const recipients = Array.from({ length: 9 }, (_, n) =>
          fixture.makeConnection(n),
        );
        for (const recipient of recipients.slice(0, 8)) {
          const originalSend = recipient.connection.send;
          recipient.connection.send = (frame) =>
            frame.type === "message.new"
              ? Deferred.succeed(writerStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(writerRelease)),
                  Effect.andThen(originalSend(frame)),
                )
              : originalSend(frame);
        }
        const ninth = recipients[8]!;
        const originalSend = ninth.connection.send;
        ninth.connection.send = (frame) =>
          originalSend(frame).pipe(
            Effect.andThen(
              frame.type === "channel.capabilities" &&
                !frame.capabilities.includes("channel.read")
                ? Deferred.succeed(readDenied, undefined)
                : Effect.void,
            ),
          );
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        yield* Layer.build(liveSessionsLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        fixture.clearStatements();
        yield* PubSub.publish(
          notifications,
          controlNotification(fixture.app.id),
        );
        yield* Deferred.await(queryStarted).pipe(Effect.timeout("1 second"));
        const broadcast = yield* Effect.forkChild(
          connections.broadcastToChannel(channel, privateMessage(channel)),
        );
        yield* Deferred.await(writerStarted).pipe(Effect.timeout("1 second"));
        yield* fixture.setPolicy({
          preset: "collaborative",
          deny: { admin: ["channel.read"] },
        });
        for (let n = 0; n < 100; n++)
          yield* PubSub.publish(
            notifications,
            controlNotification(fixture.app.id),
          );
        yield* Deferred.await(changesProcessed).pipe(
          Effect.timeout("1 second"),
        );
        yield* Deferred.succeed(writerRelease, undefined);
        yield* Fiber.join(broadcast);
        assert.isFalse(
          ninth.frames.some((frame) => frame.type === "message.new"),
        );
        yield* Deferred.succeed(queryRelease, undefined);
        yield* Deferred.await(readDenied).pipe(Effect.timeout("1 second"));
        assert.isFalse(
          ninth.frames.some(
            (frame) =>
              frame.type === "channel.capabilities" &&
              frame.capabilities.includes("channel.read"),
          ),
        );
        assert.strictEqual(
          fixture.statements.length,
          snapshots === "on" ? 4 : 8,
        );
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.live(
    "closes a revoked session while capability SQL is still blocked",
    () => {
      const fixture = deliveryFixture(2);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      // Live tests use a wall clock, while the fixtures normally use TestClock.
      for (const principal of fixture.principals)
        principal.expiresAt = Date.now() + 3600000;
      return Effect.gen(function* () {
        const { notifications, listener } = yield* makeStubListener;
        const queryStarted = yield* Deferred.make<void>();
        const queryRelease = yield* Deferred.make<void>();
        const closed = yield* Deferred.make<void>();
        const connection = fixture.makeConnection(0);
        const originalClose = connection.connection.close;
        connection.connection.close = (code, reason) =>
          originalClose(code, reason).pipe(
            Effect.andThen(Deferred.succeed(closed, undefined)),
          );
        yield* (yield* Connections).add(connection.connection, [channel]);
        fixture.before(CHANNEL_READ, () =>
          Deferred.succeed(queryStarted, undefined).pipe(
            Effect.andThen(Deferred.await(queryRelease)),
          ),
        );
        yield* Layer.build(liveSessionsLayer).pipe(
          Effect.provideService(PgListener, listener),
        );
        yield* PubSub.publish(notifications, {
          processId: 1,
          channel: "kithwire_control",
          payload: JSON.stringify({ app: fixture.app.id }),
        });
        yield* Deferred.await(queryStarted).pipe(Effect.timeout("1 second"));
        yield* fixture.revokeSession(0);
        yield* PubSub.publish(notifications, {
          processId: 1,
          channel: "kithwire_auth",
          payload: JSON.stringify({
            sid: connection.connection.principal!.sessionId,
          }),
        });
        // No release of the blocked query: the auth stream must run independently.
        yield* Deferred.await(closed).pipe(Effect.timeout("1 second"));
        assert.deepStrictEqual(connection.closes, [4001]);
        assert.lengthOf(connection.frames, 0);
        yield* Deferred.succeed(queryRelease, undefined);
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
});
