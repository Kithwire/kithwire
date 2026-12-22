import { deliveryDecision } from "../src/auth/access";
import { Writable } from "node:stream";
import { Context } from "effect";
import { HttpServer } from "effect/http";
import { Statement } from "effect/sql";
import { issueSessionToken } from "../src/auth/keys";
import { gatewayProgram } from "../src/gateway-program";
import { GATEWAY_OPTION_DEFAULTS } from "../src/gateway";
import { testConfig } from "./helpers/gateway";
import { TEST_SIGNING_KEYS } from "./helpers/jwt";
import { unprobed } from "./helpers/statement-probe";
import { randomUUID } from "node:crypto";
import { assert, it } from "@effect/vitest";
import { Clock, Effect, Layer } from "effect";
import { Access } from "../src/auth/access";
import { ResourceBindings } from "../src/auth/resource-bindings";
import { AttachmentRepository } from "../src/db/attachments";
import { MessageRepository } from "../src/db/messages";
import { ReadReceiptRepository } from "../src/db/read-receipts";
import { makeMessageFanout } from "../src/fanout/message-fanout";
import { RateLimiters } from "../src/rate-limit/rate-limiters";
import { UserRateLimits } from "../src/rate-limit/user-rate-limits";
import { ObjectStorage } from "../src/s3/object-storage";
import { UserProfiles } from "../src/user-profile/user-profiles";
import { Connections } from "../src/ws/connections";
import { makeFrameDispatcher } from "../src/ws/frame-dispatcher";
import { FrameHandlers } from "../src/ws/frame-handlers";
import { Streams } from "../src/ws/streams";
import { Typing } from "../src/ws/typing";
import { deliveryFixture } from "./helpers/delivery-fixture";

// Interleaved in one process and against the same database; every operation
// takes the production authorization, handler, repository and delivery path.

const BACKGROUND_REPOSITORIES = [
  "WebhookDeliveryRepository.",
  "WebhookEndpointRepository.",
  "UploadReservationRepository.",
];

it.effect.each(["off", "on", "off", "on"] as const)(
  "measures warm statement counts with snapshots %s",
  (snapshots) => {
    const fixture = deliveryFixture(2, 1, { snapshots });
    const services = FrameHandlers.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(Streams.layer, Typing.layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              ResourceBindings.layer,
              AttachmentRepository.layer,
              ReadReceiptRepository.layer,
              RateLimiters.layer.pipe(Layer.provideMerge(UserRateLimits.layer)),
              ObjectStorage.layer,
              UserProfiles.layer,
            ).pipe(Layer.provideMerge(fixture.layer)),
          ),
        ),
      ),
    );
    return Effect.gen(function* () {
      const access = yield* Access;
      const connections = yield* Connections;
      const messages = yield* MessageRepository;
      const dispatch = yield* makeFrameDispatcher;
      const fanout = yield* makeMessageFanout;
      const sender = fixture.makeConnection(0);
      const recipient = fixture.makeConnection(1);
      const channelId = fixture.channels[0]!.id;
      yield* connections.add(sender.connection, [channelId]);
      yield* connections.add(recipient.connection, [channelId]);
      const send = Effect.gen(function* () {
        const clientMsgId = randomUUID();
        yield* dispatch(sender.connection, {
          type: "message.send",
          msg_type: "text",
          ref: "message",
          channel_id: channelId,
          client_msg_id: clientMsgId,
          content: "hello",
        });
        const ack = sender.frames.at(-1);
        assert.strictEqual(ack?.type, "message.ack");
        if (ack?.type !== "message.ack")
          return yield* Effect.die("Missing acknowledgement");
        yield* fanout.deliver(
          {
            id: ack.id,
            channel_id: channelId,
            channel_type: "chat",
            sender_id: sender.connection.userId,
            type: "text",
            content: "hello",
            metadata: {},
            custom_type: null,
            client_msg_id: clientMsgId,
            parent_id: null,
            created_at: ack.created_at,
          },
          yield* Clock.currentTimeNanos,
        );
        assert.strictEqual(recipient.frames.at(-1)?.type, "message.new");
        return ack.id;
      });
      yield* send;
      const counts: number[] = [];
      fixture.clearStatements();
      const messageId = yield* send;
      counts.push(fixture.statements.length);
      fixture.clearStatements();
      yield* dispatch(sender.connection, {
        type: "stream.update",
        channel_id: channelId,
        stream_id: randomUUID(),
        kind: "text",
        text: "hello",
      });
      assert.strictEqual(recipient.frames.at(-1)?.type, "stream.updated");
      counts.push(fixture.statements.length);
      fixture.clearStatements();
      yield* dispatch(sender.connection, {
        type: "typing.start",
        channel_id: channelId,
      });
      assert.strictEqual(recipient.frames.at(-1)?.type, "typing.update");
      counts.push(fixture.statements.length);
      fixture.clearStatements();
      yield* dispatch(sender.connection, {
        type: "read.update",
        channel_id: channelId,
        last_read_msg_id: messageId,
      });
      assert.strictEqual(recipient.frames.at(-1)?.type, "read.updated");
      counts.push(fixture.statements.length);
      fixture.clearStatements();
      // A REST decode creates a new principal, not the authenticated socket's
      // object. This preserves its persisted session check even on warm caches.
      yield* access.require(
        { ...sender.connection.principal },
        "channel.read",
        { kind: "channel", channelId },
      );
      const page = yield* messages.list(channelId, { limit: 50 });
      assert.lengthOf(page.messages, 2);
      counts.push(fixture.statements.length);
      assert.deepStrictEqual(
        counts,
        snapshots === "on" ? [2, 0, 0, 3, 3] : [10, 6, 6, 9, 6],
      );
    }).pipe(Effect.provide(services));
  },
);

it.live.each(["off", "on", "off", "on"] as const)(
  "measures a real warm REST history request with snapshots %s",
  (snapshots) => {
    const fixture = deliveryFixture(1, 1, { snapshots });
    const principal = fixture.principals[0]!;
    principal.expiresAt = Math.floor(Date.now() / 1000) * 1000 + 3600000;
    return Effect.gen(function* () {
      const channelId = fixture.channels[0]!.id;
      const messages = yield* MessageRepository;
      yield* unprobed(
        messages.insert({
          channelId,
          senderId: principal.userId,
          type: "text",
          content: "history",
          metadata: {},
          clientMsgId: randomUUID(),
        }),
      );
      const services = yield* Layer.build(
        gatewayProgram(testConfig({ authorizationSnapshots: snapshots }), {
          ...GATEWAY_OPTION_DEFAULTS,
          drainMs: 0,
          host: "127.0.0.1",
          logDestination: new Writable({
            write(_chunk, _encoding, done) {
              done();
            },
          }),
        }),
      ).pipe(
        Effect.provideService(
          Statement.CurrentTransformer,
          fixture.statementTransformer,
        ),
      );
      const { address } = Context.get(services, HttpServer.HttpServer);
      if (address._tag === "UnixPathAddress")
        return yield* Effect.die("Expected TCP listener");
      const token = issueSessionToken(
        principal,
        TEST_SIGNING_KEYS,
        Math.floor(Date.now() / 1000),
      );
      const history = Effect.tryPromise(async () => {
        const response = await fetch(
          `http://127.0.0.1:${address.port}/channels/${channelId}/messages?limit=50`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        assert.strictEqual(response.status, 200);
        const body = await response.json();
        assert.nestedPropertyVal(body, "messages.length", 1);
      });
      yield* history;
      fixture.clearStatements();
      yield* history;
      // Background work shares the transformer but is not REST work: outbox
      // polls, and the webhook worker's and upload cleanup's own loops and
      // gauges, which run on timers of their own whether or not a request
      // is in flight.
      assert.lengthOf(
        fixture.statements.filter(
          (method) =>
            method !== "outside a repository" &&
            !BACKGROUND_REPOSITORIES.some((name) => method.startsWith(name)),
        ),
        snapshots === "on" ? 3 : 6,
      );
    }).pipe(Effect.provide(fixture.authorization));
  },
);

it.effect(
  "user-trigger ingress denies connected principals and reads unregistered sessions",
  () => {
    const fixture = deliveryFixture(2, 1, {
      snapshots: "on",
      notifications: true,
    });
    return Effect.gen(function* () {
      const access = yield* Access;
      const channelId = fixture.channels[0]!.id;
      for (let n = 0; n < 2; n++)
        yield* (yield* Connections).add(fixture.makeConnection(n).connection, [
          channelId,
        ]);
      yield* access.delivery(fixture.principals, [channelId]);
      yield* fixture.disableUser(1);
      fixture.clearStatements();
      const delivery = yield* access.delivery(fixture.principals, [channelId]);
      assert.deepStrictEqual(fixture.statements, []);
      assert.strictEqual(
        deliveryDecision(delivery, fixture.principals[1]!, channelId, 0),
        "revoked",
      );
      assert.strictEqual(
        deliveryDecision(delivery, fixture.principals[0]!, channelId, 0),
        "deliver",
      );
      const unregistered = { ...fixture.principals[1]! };
      const checked = yield* access.delivery([unregistered], [channelId]);
      assert.deepStrictEqual(fixture.statements, [
        "SessionRepository.activePrincipals",
      ]);
      assert.strictEqual(
        deliveryDecision(checked, unregistered, channelId, 0),
        "revoked",
      );
    }).pipe(Effect.provide(fixture.layer));
  },
);
