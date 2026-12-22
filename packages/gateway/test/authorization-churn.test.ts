import { Clock } from "effect";
import { RevokedSessions } from "../src/auth/revoked-sessions";
import { assert, it } from "@effect/vitest";
import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { Access, deliveryDecision } from "../src/auth/access";
import { AuthorizationSnapshots } from "../src/auth/authorization-snapshots";
import { MessageRepository } from "../src/db/messages";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { unprobed } from "./helpers/statement-probe";

it.effect(
  "unrelated invalidation during a message-target request preserves authorization",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const connections = yield* Connections;
      const snapshots = yield* AuthorizationSnapshots;
      const messages = yield* MessageRepository;
      const channelId = fixture.channels[0]!.id;
      const sender = fixture.makeConnection(0);
      yield* connections.add(sender.connection, [channelId]);
      const inserted = yield* unprobed(
        messages.insert({
          channelId,
          senderId: "user-0",
          type: "text",
          content: "x",
          metadata: {},
          clientMsgId: randomUUID(),
        }),
      );
      const id = inserted.id;
      const require = access.require(
        sender.connection.principal,
        "message.update_own",
        {
          kind: "message",
          channelId,
          messageId: Number(id),
        },
      );
      yield* require; // warm
      // A different application's channel changes while this request reads its message.
      fixture.before("MessageRepository.getById", () =>
        Effect.sync(() => snapshots.invalidate("some-other-app", randomUUID())),
      );
      assert.include(yield* require, "message.update_own");
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "unrelated invalidation after a delivery read preserves authorization",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const connections = yield* Connections;
      const snapshots = yield* AuthorizationSnapshots;
      const channelId = fixture.channels[0]!.id;
      yield* connections.add(fixture.makeConnection(1).connection, [channelId]);
      const authorization = yield* access.delivery(fixture.principals, [
        channelId,
      ]);
      snapshots.invalidate("some-other-app", randomUUID());
      const decision = deliveryDecision(
        authorization,
        fixture.principals[1]!,
        channelId,
        0,
      );
      assert.strictEqual(decision, "deliver");
    }).pipe(Effect.provide(fixture.layer));
  },
);

it.effect(
  "unrelated churn during cold reads delivers to every recipient",
  () => {
    const fixture = deliveryFixture(3, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const snapshots = yield* AuthorizationSnapshots;
      const channelId = fixture.channels[0]!.id;
      const recipients = [1, 2].map((n) => fixture.makeConnection(n));
      for (const r of recipients)
        yield* connections.add(r.connection, [channelId]);
      // Every cold channel read overlaps one unrelated membership notification.
      fixture.before("ChannelRepository.authorization", () =>
        Effect.sync(() => snapshots.invalidate("some-other-app", randomUUID())),
      );
      yield* connections.broadcastToChannel(channelId, {
        type: "message.deleted",
        channel_id: channelId,
        id: 1,
      });
      yield* fixture.idle;
      for (const r of recipients) {
        assert.deepStrictEqual(r.closes, []);
        assert.lengthOf(r.frames, 1);
      }
    }).pipe(Effect.provide(fixture.layer));
  },
);

for (const change of [
  "other channel",
  "other application",
  "other policy",
  "flush",
] as const)
  for (const warm of [false, true]) {
    it.effect(
      `${change} during a ${warm ? "warm" : "cold"} request rereads only when needed`,
      () => {
        const fixture = deliveryFixture(1, 2, { snapshots: "on" });
        return Effect.gen(function* () {
          const access = yield* Access;
          const snapshots = yield* AuthorizationSnapshots;
          const channelId = fixture.channels[0]!.id;
          const connection = fixture.makeConnection(0).connection;
          yield* (yield* Connections).add(connection, [channelId]);
          const message = yield* unprobed(
            (yield* MessageRepository).insert({
              channelId,
              senderId: connection.userId,
              type: "text",
              content: "hi",
              metadata: {},
              clientMsgId: randomUUID(),
            }),
          );
          const require = access.require(
            connection.principal,
            "message.update_own",
            { kind: "message", channelId, messageId: message.id },
          );
          if (warm) yield* require;
          fixture.before(
            warm
              ? "MessageRepository.getById"
              : "ChannelRepository.authorization",
            (n) =>
              Effect.sync(() => {
                if (n !== 1) return;
                switch (change) {
                  case "other channel":
                    snapshots.invalidate(
                      fixture.app.id,
                      fixture.channels[1]!.id,
                    );
                    break;
                  case "other application":
                    snapshots.invalidate("other-app", randomUUID());
                    break;
                  case "other policy":
                    snapshots.invalidate("other-app");
                    break;
                  case "flush":
                    snapshots.flush();
                    break;
                }
              }),
          );
          assert.include(yield* require, "message.update_own");
        }).pipe(Effect.provide(fixture.layer));
      },
    );

    it.effect(
      `${change} during a ${warm ? "warm" : "cold"} broadcast delivers without recovery`,
      () => {
        const fixture = deliveryFixture(1, 2, { snapshots: "on" });
        return Effect.gen(function* () {
          const connections = yield* Connections;
          const snapshots = yield* AuthorizationSnapshots;
          const channelId = fixture.channels[0]!.id;
          const recipient = fixture.makeConnection(0);
          yield* connections.add(recipient.connection, [channelId]);
          if (warm)
            yield* (yield* Access).delivery(fixture.principals, [channelId]);
          // A sweep requires a session read even when authority is warm.
          if (warm)
            (yield* RevokedSessions).beginSweep(yield* Clock.currentTimeMillis);
          fixture.before(
            warm
              ? "SessionRepository.activePrincipals"
              : "ChannelRepository.authorization",
            (n) =>
              Effect.sync(() => {
                if (n !== 1) return;
                switch (change) {
                  case "other channel":
                    snapshots.invalidate(
                      fixture.app.id,
                      fixture.channels[1]!.id,
                    );
                    break;
                  case "other application":
                    snapshots.invalidate("other-app", randomUUID());
                    break;
                  case "other policy":
                    snapshots.invalidate("other-app");
                    break;
                  case "flush":
                    snapshots.flush();
                    break;
                }
              }),
          );
          yield* connections.broadcastToChannel(channelId, {
            type: "message.deleted",
            channel_id: channelId,
            id: 1,
          });
          assert.deepStrictEqual(recipient.closes, []);
          assert.deepStrictEqual(recipient.frames, [
            { type: "message.deleted", channel_id: channelId, id: 1 },
          ]);
        }).pipe(Effect.provide(fixture.layer));
      },
    );
  }

for (const removed of [false, true])
  it.effect(
    `repeated channel invalidations use fresh membership, removed=${removed}`,
    () => {
      const fixture = deliveryFixture(1, 1, { snapshots: "on" });
      return Effect.gen(function* () {
        const access = yield* Access;
        const connections = yield* Connections;
        const channelId = fixture.channels[0]!.id;
        fixture.before("ChannelRepository.authorization", (n) =>
          Effect.gen(function* () {
            if (removed && n === 1) yield* fixture.removeMember(0);
            yield* connections.invalidateAuthorization(
              fixture.app.id,
              channelId,
            );
          }),
        );
        const read = access.require(fixture.principals[0]!, "channel.read", {
          kind: "channel",
          channelId,
        });
        if (removed) assert.strictEqual((yield* Effect.flip(read)).status, 403);
        else assert.include(yield* read, "channel.read");
        assert.lengthOf(
          fixture.statements.filter(
            (s) => s === "ChannelRepository.authorization",
          ),
          2,
        );
        fixture.before("ChannelRepository.authorization", undefined);
        fixture.clearStatements();
        const snapshots = yield* AuthorizationSnapshots;
        yield* snapshots.channel(channelId);
        assert.include(fixture.statements, "ChannelRepository.authorization");
      }).pipe(Effect.provide(fixture.layer));
    },
  );
