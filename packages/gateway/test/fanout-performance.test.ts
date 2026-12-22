import { Clock } from "effect";
import { RevokedSessions } from "../src/auth/revoked-sessions";
import { assert, describe, it } from "@effect/vitest";
import type { ServerFrame } from "@kithwire/chat-core";
import { type Context, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { Access } from "../src/auth/access";
import { SessionRepository } from "../src/db/sessions";
import { messageNewFrame } from "../src/fanout/message-frames";
import { Connections } from "../src/ws/connections";
import {
  CHANNEL_READ,
  type DeliveryFixture,
  deliveryFixture as baseDeliveryFixture,
  SESSION_READ,
} from "./helpers/delivery-fixture";
import { captureLogs } from "./helpers/effect-logs";

const typing = (channel: string) =>
  ({
    type: "typing.update",
    channel_id: channel,
    user_id: "sender",
    is_typing: true,
  }) as const;

// Every read of the channel's delivery resources lands after a control change
// invalidated its authorization (`which` picks the reads, by count).
const invalidateChannelReads = (
  fixture: DeliveryFixture,
  connections: Context.Service.Shape<typeof Connections>,
  channel: string,
  which: (read: number) => boolean = () => true,
) =>
  fixture.before(CHANNEL_READ, (read) =>
    which(read)
      ? connections
          .invalidateAuthorization(fixture.app.id, channel)
          .pipe(Effect.asVoid)
      : Effect.void,
  );

const messageNew = (channel: string, content = "hello") =>
  messageNewFrame(
    {
      id: 42,
      channel_id: channel,
      channel_type: "chat",
      sender_id: "user-0",
      type: "text",
      content,
      metadata: {},
      custom_type: null,
      client_msg_id: "recover",
      parent_id: null,
      created_at: "1970-01-01T00:00:00.000Z",
    },
    { userId: "user-0", nickname: "Sender" },
    [],
  );

const ephemeralFrame = (
  type: "typing.update" | "presence.update" | "stream.updated" | "stream.ended",
  channel: string,
): ServerFrame =>
  type === "typing.update"
    ? typing(channel)
    : type === "presence.update"
      ? { type, user_id: "sender", status: "online" }
      : type === "stream.updated"
        ? {
            type,
            channel_id: channel,
            stream_id: "s",
            kind: "text",
            text: "token",
            sender_id: "sender",
          }
        : {
            type,
            channel_id: channel,
            stream_id: "s",
            status: "cancelled",
            sender_id: "sender",
          };

// Writers of the first `count` recipients wait at `started` (completed when
// the last of them starts) until `release`.
const holdWriters = (
  recipients: ReadonlyArray<ReturnType<DeliveryFixture["makeConnection"]>>,
  count: number,
  started: Deferred.Deferred<void>,
  release: Deferred.Deferred<void>,
) => {
  let writers = 0;
  for (const recipient of recipients.slice(0, count)) {
    const send = recipient.connection.send;
    recipient.connection.send = (value) =>
      Effect.sync(() => ++writers).pipe(
        Effect.andThen((n) =>
          n === count ? Deferred.succeed(started, undefined) : Effect.void,
        ),
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(send(value)),
      );
  }
};

describe.each(["off", "on"] as const)("fan-out (%s)", (snapshots) => {
  const deliveryFixture = (
    users: number,
    channels = 1,
    options: Parameters<typeof baseDeliveryFixture>[2] = {},
  ) =>
    baseDeliveryFixture(users, channels, {
      snapshots,
      notifications: true,
      ...options,
    });
  it.effect.each([
    "typing.update",
    "presence.update",
    "stream.updated",
    "stream.ended",
  ] as const)(
    "keeps sockets alive during exhausted %s authorization, and resumes healthy delivery",
    (type) => {
      const fixture = deliveryFixture(2);
      const channel = fixture.channels[0]!.id;
      const ephemeral = ephemeralFrame(type, channel);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = [
          fixture.makeConnection(0),
          fixture.makeConnection(1),
        ];
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        invalidateChannelReads(fixture, connections, channel);
        yield* connections.broadcastToChannel(channel, ephemeral);
        assert.isTrue(
          recipients.every(
            (r) => r.frames.length === 0 && r.closes.length === 0,
          ),
        );
        assert.strictEqual(yield* connections.totalConnections, 2);
        assert.isTrue(
          logs.entries.some(
            (e) =>
              e.message ===
              (type === "presence.update"
                ? "Socket state delivery deferred after authorization changes"
                : "Socket frame undelivered after authorization retries; transient frame dropped"),
          ),
        );
        fixture.before(CHANNEL_READ, undefined);
        yield* connections.broadcastToChannel(channel, ephemeral);
        assert.isTrue(
          recipients.every(
            (r) => r.frames.length === 1 && r.closes.length === 0,
          ),
        );
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );

  it.effect(
    "sends generic shutdown control without querying the database",
    () => {
      const fixture = deliveryFixture(2);
      const channel = fixture.channels[0]!.id;
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = [
          fixture.makeConnection(0),
          fixture.makeConnection(1),
        ];
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        fixture.principals[0]!.expiresAt = 0;
        fixture.clearStatements();
        yield* connections.announceShutdown;
        assert.deepStrictEqual(fixture.statements, []);
        for (const recipient of recipients)
          assert.deepStrictEqual(recipient.frames, [
            { type: "connection.closing", reason: "Server shutting down" },
          ]);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  // A message.new whose channel authorization changed during every read.
  const fencedRecipient = (fixture: DeliveryFixture, channel: string) =>
    Effect.gen(function* () {
      const connections = yield* Connections;
      const recipient = fixture.makeConnection(0);
      yield* connections.add(recipient.connection, [channel]);
      invalidateChannelReads(fixture, connections, channel);
      yield* connections.broadcastToChannel(
        channel,
        messageNew(channel, "must never appear in a close reason"),
      );
      return { recipient, connections };
    });
  it.effect.each(["lower", "upper"] as const)(
    "supplies a bounded message recovery cursor for a %s-case channel id",
    (spelling) => {
      const fixture = deliveryFixture(1);
      const stored = fixture.channels[0]!.id;
      const channel = spelling === "upper" ? stored.toUpperCase() : stored;
      return Effect.gen(function* () {
        const { recipient, connections } = yield* fencedRecipient(
          fixture,
          channel,
        );
        assert.deepStrictEqual(recipient.closes, [1011]);
        assert.deepStrictEqual(recipient.closeReasons, [`sync:${stored}`]);
        assert.isAtMost(
          new TextEncoder().encode(recipient.closeReasons[0]).byteLength,
          123,
        );
        assert.strictEqual(yield* connections.totalConnections, 0);
      }).pipe(
        Effect.provide(fixture.layer),
        Effect.provide(captureLogs().layer),
      );
    },
  );
  it.effect(
    "refuses to build a recovery cursor from a channel id that is no UUID",
    () => {
      const fixture = deliveryFixture(1);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const { recipient, connections } = yield* fencedRecipient(
          fixture,
          "channel-0",
        );
        assert.deepStrictEqual(recipient.closes, []);
        assert.strictEqual(yield* connections.totalConnections, 1);
        // Postgres refuses the id on the read and its retry (22P02); no
        // cursor is built from it.
        assert.deepStrictEqual(
          logs.entries.map(({ message, cause }) => ({ message, cause })),
          [
            {
              message: "Broadcast channel authorization failed",
              cause: true,
            },
            {
              message: "Broadcast channel authorization failed",
              cause: true,
            },
            { message: "Socket broadcast failed", cause: true },
          ],
        );
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.effect.each([
    "message.updated",
    "message.deleted",
    "card.actioned",
  ] as const)(
    "requests latest-state recovery for an unsent persisted %s mutation",
    (type) => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      const mutation: ServerFrame =
        type === "message.deleted"
          ? { type, channel_id: channel, id: 42 }
          : type === "message.updated"
            ? {
                type,
                channel_id: channel,
                id: 42,
                content: "private edit",
                metadata: {},
                updated_at: "1970-01-01T00:00:00.000Z",
              }
            : {
                type,
                channel_id: channel,
                message_id: 42,
                action: "choose",
                data: {},
                user_id: "user-0",
                at: "1970-01-01T00:00:00.000Z",
              };
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipient = fixture.makeConnection(0);
        yield* connections.add(recipient.connection, [channel]);
        invalidateChannelReads(fixture, connections, channel);
        yield* connections.broadcastToChannel(channel, mutation);
        assert.lengthOf(recipient.frames, 0);
        assert.deepStrictEqual(recipient.closes, [1011]);
        assert.deepStrictEqual(recipient.closeReasons, [`sync:${channel}`]);
        assert.strictEqual(yield* connections.totalConnections, 0);
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.effect.each([
    ["the session read", "sessions"],
    ["the channel read", "applications"],
  ] as const)(
    "requests recovery of an unsent message.new when %s fails",
    ([_name, table]) => {
      const fixture = deliveryFixture(1);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipient = fixture.makeConnection(0);
        yield* connections.add(recipient.connection, [channel]);
        (yield* RevokedSessions).beginSweep(yield* Clock.currentTimeMillis);
        yield* fixture.withoutTable(
          table,
          connections.broadcastToChannel(channel, messageNew(channel)),
        );
        assert.lengthOf(recipient.frames, 0);
        assert.deepStrictEqual(recipient.closeReasons, [`sync:${channel}`]);
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.effect(
    "a shared multi-channel query failure fails the batch closed with a cause without revoking valid sessions",
    () => {
      const fixture = deliveryFixture(2, 100);
      const logs = captureLogs();
      return Effect.gen(function* () {
        const result = yield* fixture.withoutTable(
          "applications",
          (yield* Access).delivery(
            fixture.principals,
            fixture.channels.map((c) => c.id),
          ),
        );
        assert.strictEqual(result.active.size, 2);
        assert.strictEqual(result.channels.size, 0);
        assert.strictEqual(result.unavailableChannels.size, 100);
        assert.isTrue(logs.entries[0]!.cause);
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "restarts unsent sockets instead of silently losing a frame after both shared snapshots are invalidated",
    () => {
      const fixture = deliveryFixture(3);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = Array.from({ length: 3 }, (_, n) =>
          fixture.makeConnection(n),
        );
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        yield* fixture.revokeSession(2);
        invalidateChannelReads(fixture, connections, channel);
        fixture.clearStatements();
        yield* connections.broadcastToChannel(channel, {
          type: "message.deleted",
          channel_id: channel,
          id: 42,
        });
        assert.isTrue(recipients.every((r) => r.frames.length === 0));
        assert.deepStrictEqual(
          recipients.map((r) => r.closes),
          [[1011], [1011], [4001]],
        );
        assert.strictEqual(yield* connections.totalConnections, 1);
        assert.lengthOf(fixture.statements, snapshots === "on" ? 6 : 4);
        assert.isTrue(
          logs.entries.some(
            (entry) =>
              entry.message ===
              "Socket frame undelivered after authorization retries; reconnect required",
          ),
        );
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.effect(
    "exhaustion never duplicates attempted writers or closes a removed queued socket",
    () => {
      const fixture = deliveryFixture(10);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = Array.from({ length: 10 }, (_, n) =>
          fixture.makeConnection(n),
        );
        const writerStarted = yield* Deferred.make<void>();
        const writerRelease = yield* Deferred.make<void>();
        holdWriters(recipients, 8, writerStarted, writerRelease);
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        invalidateChannelReads(
          fixture,
          connections,
          channel,
          (read) => read === 2,
        );
        const broadcast = yield* Effect.forkChild(
          connections.broadcastToChannel(channel, {
            type: "message.deleted",
            channel_id: channel,
            id: 42,
          }),
        );
        yield* Deferred.await(writerStarted);
        yield* connections.invalidateAuthorization(fixture.app.id, channel);
        yield* connections.remove(recipients[8]!.connection);
        yield* Deferred.succeed(writerRelease, undefined);
        yield* Fiber.join(broadcast);
        assert.isTrue(
          recipients
            .slice(0, 8)
            .every((r) => r.frames.length === 1 && r.closes.length === 0),
        );
        assert.deepStrictEqual(recipients[8]!.frames, []);
        assert.deepStrictEqual(recipients[8]!.closes, []);
        assert.deepStrictEqual(recipients[9]!.frames, []);
        assert.deepStrictEqual(recipients[9]!.closes, [1011]);
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.effect(
    "keeps generations only for live scopes and fences old snapshots after scope removal and recreation",
    () => {
      const fixture = deliveryFixture(2, 2);
      const [channel0, channel1] = fixture.channels.map((c) => c.id) as [
        string,
        string,
      ];
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const first = fixture.makeConnection(0);
        const second = fixture.makeConnection(1);
        yield* connections.add(first.connection, [channel0]);
        yield* connections.add(second.connection, [channel1]);
        const guard = yield* connections.authorizationGuard(fixture.app.id, [
          channel0,
          channel1,
        ]);
        assert.isTrue(
          yield* connections.invalidateAuthorization(fixture.app.id, channel0),
        );
        assert.isFalse(guard.isCurrent(channel0));
        assert.isTrue(guard.isCurrent(channel1));
        const beforeRemove = yield* connections.authorizationGuard(
          fixture.app.id,
          [channel0, channel1],
        );
        yield* connections.remove(first.connection);
        assert.isFalse(beforeRemove.isCurrent(channel0));
        assert.isTrue(beforeRemove.isCurrent(channel1));
        for (let n = 0; n < 1000; n++)
          assert.isFalse(
            yield* connections.invalidateAuthorization(
              fixture.app.id,
              channel0,
            ),
          );
        assert.isFalse(
          (yield* connections.authorizationScopes)(fixture.app.id, channel0),
        );
        yield* connections.add(first.connection, [channel0]);
        assert.isFalse(beforeRemove.isCurrent(channel0));
        const recreated = yield* connections.authorizationGuard(
          fixture.app.id,
          [channel0],
        );
        assert.isTrue(recreated.isCurrent(channel0));
        yield* connections.remove(first.connection);
        yield* connections.remove(second.connection);
        assert.isFalse(
          (yield* connections.authorizationScopes)(fixture.app.id),
        );
        for (let n = 0; n < 1000; n++)
          assert.isFalse(
            yield* connections.invalidateAuthorization(`old-app-${n}`),
          );
        yield* connections.add(first.connection, [channel0]);
        assert.isFalse(recreated.isCurrent(channel0));
        assert.isTrue(
          (yield* connections.authorizationGuard(fixture.app.id, [
            channel0,
          ])).isCurrent(channel0),
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
  it.effect(
    "a processed removal prevents a queued recipient from receiving the earlier DB snapshot",
    () => {
      const fixture = deliveryFixture(9);
      const channel = fixture.channels[0]!.id;
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = Array.from({ length: 9 }, (_, n) =>
          fixture.makeConnection(n),
        );
        const writerStarted = yield* Deferred.make<void>();
        const writerRelease = yield* Deferred.make<void>();
        holdWriters(recipients, 1, writerStarted, writerRelease);
        for (const recipient of recipients.slice(1, 8)) {
          const send = recipient.connection.send;
          recipient.connection.send = (value) =>
            Deferred.await(writerRelease).pipe(Effect.andThen(send(value)));
        }
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        const broadcast = yield* Effect.forkChild(
          connections.broadcastToChannel(channel, typing(channel)),
        );
        yield* Deferred.await(writerStarted);
        yield* connections.removeChannelMember(channel, {
          applicationId: fixture.app.id,
          userId: "user-8",
        });
        yield* Deferred.succeed(writerRelease, undefined);
        yield* Fiber.join(broadcast);
        assert.lengthOf(recipients[8]!.frames, 0);
        assert.isTrue(
          recipients.slice(0, 8).some((r) => r.frames.length === 1),
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
  it.effect(
    "a shared resource query failure preserves valid sessions and marks every requested channel unavailable",
    () => {
      const fixture = deliveryFixture(1);
      const other = deliveryFixture(1);
      const logs = captureLogs();
      const channels = [fixture.channels[0]!.id, other.channels[0]!.id];
      return Effect.gen(function* () {
        const access = yield* Access;
        const result = yield* fixture.withoutTable(
          "applications",
          access.delivery(
            [fixture.principals[0]!, other.principals[0]!],
            channels,
          ),
        );
        assert.strictEqual(result.active.size, 2);
        assert.strictEqual(result.channels.size, 0);
        assert.isTrue(
          channels.every((channel) => result.unavailableChannels.has(channel)),
        );
        assert.deepStrictEqual(
          logs.entries.map((entry) => entry.message),
          Array.from(
            { length: snapshots === "on" ? 2 : 1 },
            () => "Broadcast channel authorization failed",
          ),
        );
        assert.isTrue(logs.entries[0]!.cause);
      }).pipe(
        Effect.provide(
          other.seed.pipe(Layer.provideMerge(fixture.authorization)),
        ),
        Effect.provide(logs.layer),
      );
    },
  );

  it.effect(
    "a failed shared session query sends nothing and a later healthy broadcast resumes",
    () => {
      const fixture = deliveryFixture(2);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = [
          fixture.makeConnection(0),
          fixture.makeConnection(1),
        ];
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        const revoked = yield* RevokedSessions;
        const sweep = revoked.beginSweep(yield* Clock.currentTimeMillis);
        yield* fixture.withoutTable(
          "sessions",
          connections.broadcastToChannel(channel, typing(channel)),
        );
        assert.isTrue(
          recipients.every(
            (r) => r.frames.length === 0 && r.closes.length === 0,
          ),
        );
        revoked.endSweep(sweep, true);
        yield* connections.broadcastToChannel(channel, typing(channel));
        assert.isTrue(recipients.every((r) => r.frames.length === 1));
        assert.deepStrictEqual(
          logs.entries.map((entry) => entry.message),
          [
            "Socket broadcast authorization failed",
            "Socket broadcast authorization failed",
            "Socket frame undelivered after authorization retries; transient frame dropped",
          ],
        );
        assert.isTrue(logs.entries[0]!.cause);
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );
  it.effect(
    "a single-channel query failure fails closed while a later healthy channel broadcast remains authorized",
    () => {
      const fixture = deliveryFixture(2, 2);
      const [channel0, channel1] = fixture.channels.map((c) => c.id) as [
        string,
        string,
      ];
      const logs = captureLogs();
      return Effect.gen(function* () {
        const access = yield* Access;
        const result = yield* fixture.withoutTable(
          "applications",
          access.delivery(fixture.principals, [channel0]),
        );
        assert.strictEqual(result.active.size, 2);
        assert.isFalse(result.channels.has(channel0));
        assert.isTrue(result.unavailableChannels.has(channel0));
        const healthy = yield* access.delivery(fixture.principals, [channel1]);
        assert.isTrue(
          healthy.channels
            .get(channel1)!
            .members.get("user-1")!
            .includes("channel.read"),
        );
        assert.deepStrictEqual(
          logs.entries.map((entry) => entry.message),
          ["Broadcast channel authorization failed"],
        );
        assert.isTrue(logs.entries[0]!.cause);
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      );
    },
  );
  it.effect(
    "checks expiry again when a queued recipient reaches delivery after the DB snapshot",
    () => {
      const fixture = deliveryFixture(9);
      const channel = fixture.channels[0]!.id;
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = Array.from({ length: 9 }, (_, n) =>
          fixture.makeConnection(n),
        );
        const writerStarted = yield* Deferred.make<void>();
        const writerRelease = yield* Deferred.make<void>();
        holdWriters(recipients, 1, writerStarted, writerRelease);
        for (const recipient of recipients.slice(1, 8)) {
          const send = recipient.connection.send;
          recipient.connection.send = (value) =>
            Deferred.await(writerRelease).pipe(Effect.andThen(send(value)));
        }
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        const broadcast = yield* Effect.forkChild(
          connections.broadcastToChannel(channel, typing(channel)),
        );
        yield* Deferred.await(writerStarted);
        yield* TestClock.adjust(fixture.principals[0]!.expiresAt);
        yield* Deferred.succeed(writerRelease, undefined);
        yield* Fiber.join(broadcast);
        assert.lengthOf(recipients[8]!.frames, 0);
        assert.deepStrictEqual(recipients[8]!.closes, [4001]);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
  it.effect.each([20, 2000])(
    "bounds warm SQL reads with %i recipients and applies notified changes",
    (count) => {
      const fixture = deliveryFixture(count);
      const channel = fixture.channels[0]!.id;
      const expectedStatements =
        snapshots === "off"
          ? Array.from({ length: 10 }, () => [
              SESSION_READ,
              CHANNEL_READ,
            ]).flat()
          : [
              "ChannelRepository.authorization",
              "IdentityRepository.application",
              ...Array.from(
                { length: count > 100 ? 9 : 0 },
                () => "ChannelRepository.authorization",
              ),
            ];
      const expectedTotal = expectedStatements.length + 2;
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = Array.from({ length: count }, (_, n) =>
          fixture.makeConnection(n),
        );
        for (const recipient of recipients)
          yield* connections.add(recipient.connection, [channel]);
        fixture.clearStatements();
        for (let n = 0; n < 10; n++)
          yield* connections.broadcastToChannel(channel, typing(channel));
        assert.deepStrictEqual(fixture.statements, expectedStatements);
        assert.isTrue(recipients.every((r) => r.frames.length === 10));
        // Subscription maps deliberately remain stale here: the persisted
        // membership and policy checks must still prevent the next delivery.
        yield* fixture.removeMember(0);
        yield* fixture.revokeSession(1);
        yield* fixture.disableUser(2);
        yield* fixture.setPolicy({
          preset: "collaborative",
          deny: { member: ["channel.read"] },
        });
        yield* connections.broadcastToChannel(channel, typing(channel));
        assert.lengthOf(recipients[0]!.frames, 10);
        assert.deepStrictEqual(recipients[1]!.closes, [4001]);
        assert.deepStrictEqual(recipients[2]!.closes, [4001]);
        assert.lengthOf(recipients[3]!.frames, 10);
        assert.lengthOf(recipients[4]!.frames, 11);
        assert.lengthOf(fixture.statements, expectedTotal);
      }).pipe(Effect.provide(fixture.layer));
    },
    30000,
  );

  it.effect(
    "deduplicates application and channel reads for 2000 sessions in 20 channels",
    () => {
      const fixture = deliveryFixture(2000, 20);
      const channel = fixture.channels[0]!.id;
      return Effect.gen(function* () {
        const access = yield* Access;
        fixture.clearStatements();
        const result = yield* access.delivery(
          fixture.principals,
          fixture.channels.flatMap((c) =>
            Array.from({ length: 2000 }, () => c.id),
          ),
        );
        assert.strictEqual(result.active.size, 2000);
        assert.strictEqual(result.channels.size, 20);
        assert.deepStrictEqual(
          fixture.statements,
          snapshots === "off"
            ? [SESSION_READ, CHANNEL_READ]
            : [
                SESSION_READ,
                "ChannelRepository.authorization",
                "IdentityRepository.application",
                ...Array.from(
                  { length: 19 },
                  () => "ChannelRepository.authorization",
                ),
              ],
        );
        // Role calculations are shared by all recipients, while membership is
        // still individual and metadata/display roles do not confer authority.
        const members = result.channels.get(channel)!.members;
        assert.strictEqual(members.get("user-0"), members.get("user-2"));
        assert.strictEqual(members.get("user-1"), members.get("user-3"));
      }).pipe(Effect.provide(fixture.authorization));
    },
    30000,
  );

  it.effect(
    "one recipient defect is fail closed and does not abort the other recipients",
    () => {
      const fixture = deliveryFixture(3);
      const channel = fixture.channels[0]!.id;
      const logs = captureLogs();
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const failed = fixture.makeConnection(0);
        const healthy = fixture.makeConnection(1);
        const revoked = fixture.makeConnection(2);
        failed.connection.send = () =>
          Effect.die(new Error("sensitive internal detail"));
        yield* fixture.revokeSession(2);
        for (const recipient of [failed, healthy, revoked])
          yield* connections.add(recipient.connection, [channel]);
        yield* connections.broadcastToChannel(channel, typing(channel));
        assert.lengthOf(failed.frames, 0);
        assert.deepStrictEqual(healthy.frames, [typing(channel)]);
        assert.deepStrictEqual(revoked.closes, [4001]);
        // The revoked recipient's close is logged as such (ws/session-close.ts).
        const failures = logs.entries.filter(
          (entry) => entry.message !== "WebSocket session closed",
        );
        assert.deepStrictEqual(
          failures.map((entry) => entry.message),
          ["Socket recipient delivery failed"],
        );
        assert.isTrue(failures[0]!.cause);
      }).pipe(Effect.provide(fixture.layer), Effect.provide(logs.layer));
    },
  );

  it.effect(
    "batched session validation binds user, application, expiry and each principal object",
    () => {
      const fixture = deliveryFixture(1);
      return Effect.gen(function* () {
        const sessions = yield* SessionRepository;
        const valid = fixture.principals[0]!;
        const principals = [
          valid,
          { ...valid, userId: "other-user" },
          { ...valid, applicationId: "other-app" },
          { ...valid, expiresAt: valid.expiresAt + 1000 },
        ];
        const result = yield* sessions.activePrincipals(principals, 0);
        assert.deepStrictEqual([...result], [valid]);
        assert.strictEqual(
          (yield* sessions.activePrincipals([valid], valid.expiresAt)).size,
          0,
        );
        fixture.clearStatements();
        assert.strictEqual((yield* sessions.activePrincipals([], 0)).size, 0);
        assert.deepStrictEqual(fixture.statements, []);
      }).pipe(Effect.provide(fixture.authorization));
    },
  );
});
