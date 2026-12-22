import { randomUUID } from "node:crypto";
import { assert, it } from "@effect/vitest";
import { Clock, Effect, Layer } from "effect";
import { ResourceBindings } from "../src/auth/resource-bindings";
import { AttachmentRepository } from "../src/db/attachments";
import { ReadReceiptRepository } from "../src/db/read-receipts";
import { makeMessageFanout } from "../src/fanout/message-fanout";
import { RateLimiters } from "../src/rate-limit/rate-limiters";
import { UserRateLimits } from "../src/rate-limit/user-rate-limits";
import { ObjectStorage } from "../src/s3/object-storage";
import { UserProfiles } from "../src/user-profile/user-profiles";
import { makeWebhookDelivery } from "../src/webhooks/delivery";
import { Connections } from "../src/ws/connections";
import { makeFrameDispatcher } from "../src/ws/frame-dispatcher";
import { FrameHandlers } from "../src/ws/frame-handlers";
import { Streams } from "../src/ws/streams";
import { Typing } from "../src/ws/typing";
import { receiver, webhookFixture } from "./helpers/webhook-fixture";

// What webhooks cost in statements. A warm message.send with an
// endpoint subscribed stays at the two statements snapshot-statements.test.ts
// measures without one: the send's transaction records nothing for webhooks.
// The dispatcher's one claim statement, which already ran per batch, also
// records the event: one row, whatever the number of endpoints. The delivery
// worker spends the rest, off the send's path: one statement expands a batch
// of events into deliveries and one claims a batch; each delivery then reads
// the offline members, hands off (the check just before the request leaves)
// and records its outcome.
it.effect(
  "keeps a warm send at two statements; its webhook is one expansion, one claim and three per delivery",
  () => {
    const fixture = webhookFixture(3);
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
      const hook = yield* receiver();
      yield* fixture.endpoint(hook.url);
      const connections = yield* Connections;
      const dispatch = yield* makeFrameDispatcher;
      const fanout = yield* makeMessageFanout;
      const { claim, deliver } = yield* makeWebhookDelivery;
      const sender = fixture.makeConnection(0);
      const recipient = fixture.makeConnection(1);
      const channelId = fixture.channels[0]!.id;
      yield* connections.add(sender.connection, [channelId]);
      yield* connections.add(recipient.connection, [channelId]);

      // One Message from the frame to its webhook; the statements of each
      // stage, by repository method.
      const cycle = Effect.gen(function* () {
        const clientMsgId = randomUUID();
        // The outbox is deployment-wide: what an earlier suite left in it is
        // dispatched first, so the measured dispatch is this send's alone.
        while ((yield* fixture.dispatchOutbox) > 0);
        fixture.clearStatements();
        yield* dispatch(sender.connection, {
          type: "message.send",
          msg_type: "text",
          ref: "message",
          channel_id: channelId,
          client_msg_id: clientMsgId,
          content: "hello",
        });
        const ack = sender.frames.at(-1);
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
        const send = [...fixture.statements];

        fixture.clearStatements();
        assert.strictEqual(yield* fixture.dispatchOutbox, 1);
        const record = [...fixture.statements];

        fixture.clearStatements();
        assert.deepStrictEqual(yield* fixture.expandEvents, {
          events: 1,
          deliveries: 1,
        });
        const claimed = yield* claim(16, []);
        assert.lengthOf(claimed, 1);
        yield* deliver(claimed[0]!);
        return { send, record, delivery: [...fixture.statements] };
      });

      yield* cycle;
      const warm = yield* cycle;

      assert.lengthOf(warm.send, 2);
      // The dispatcher's claim: the statement that announces the Message.
      assert.deepStrictEqual(warm.record, ["outside a repository"]);
      assert.deepStrictEqual(warm.delivery, [
        "WebhookDeliveryRepository.expand",
        "WebhookDeliveryRepository.claim",
        "IdentityRepository.readableMemberUserIds",
        "WebhookDeliveryRepository.handoff",
        "WebhookDeliveryRepository.delivered",
      ]);
      // user-1 has a socket open; user-2 has none.
      assert.deepStrictEqual(
        hook.requests.map((request) => request.event.data["offline_user_ids"]),
        [["user-2"], ["user-2"]],
      );
    }).pipe(Effect.provide(services));
  },
);
