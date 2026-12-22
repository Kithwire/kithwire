import { randomUUID } from "node:crypto";
import { assert, it } from "@effect/vitest";
import { Clock, Effect, Layer } from "effect";
import { AuthorizationSnapshots } from "../src/auth/authorization-snapshots";
import { ResourceBindings } from "../src/auth/resource-bindings";
import { AttachmentRepository } from "../src/db/attachments";
import { MessageRepository } from "../src/db/messages";
import { makeMessageFanout } from "../src/fanout/message-fanout";
import { UserProfiles } from "../src/user-profile/user-profiles";
import { ObjectStorage } from "../src/s3/object-storage";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { unprobed } from "./helpers/statement-probe";

// One membership change invalidates its channel up to four times in production:
// the local commit, kithwire_membership ingress, membership mutation and kithwire_control.
for (const invalidations of [1, 2] as const)
  it.effect(
    `${invalidations} same-channel invalidation(s) during a message fan-out's channel read`,
    () => {
      const fixture = deliveryFixture(5, 1, { snapshots: "on" });
      const services = Layer.mergeAll(
        ResourceBindings.layer,
        AttachmentRepository.layer,
        ObjectStorage.layer,
        UserProfiles.layer,
      ).pipe(Layer.provideMerge(fixture.layer));
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const snapshots = yield* AuthorizationSnapshots;
        const messages = yield* MessageRepository;
        const fanout = yield* makeMessageFanout;
        const channelId = fixture.channels[0]!.id;
        const recipients = [1, 2, 3].map((n) => fixture.makeConnection(n));
        for (const r of recipients)
          yield* connections.add(r.connection, [channelId]);
        const clientMsgId = randomUUID();
        const inserted = yield* unprobed(
          messages.insert({
            channelId,
            senderId: "user-0",
            type: "text",
            content: "hi",
            metadata: {},
            clientMsgId,
          }),
        );
        // Only the fan-out's own channel reads race (statements 1 and 2); the
        // broadcast's later reads do not.
        fixture.before("ChannelRepository.authorization", (n) =>
          Effect.sync(() => {
            if (n <= invalidations)
              snapshots.invalidate(fixture.app.id, channelId);
          }),
        );
        yield* fanout.deliver(
          {
            id: inserted.id,
            channel_id: channelId,
            channel_type: "chat",
            sender_id: "user-0",
            type: "text",
            content: "hi",
            metadata: {},
            custom_type: null,
            client_msg_id: clientMsgId,
            parent_id: null,
            created_at: new Date(0).toISOString(),
          },
          yield* Clock.currentTimeNanos,
        );
        yield* fixture.idle;
        for (const recipient of recipients) {
          assert.deepStrictEqual(recipient.closes, []);
          assert.lengthOf(
            recipient.frames.filter((frame) => frame.type === "message.new"),
            1,
          );
        }
      }).pipe(Effect.provide(services));
    },
  );
