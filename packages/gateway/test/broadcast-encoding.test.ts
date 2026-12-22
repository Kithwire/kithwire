import { assert, describe, it } from "@effect/vitest";
import type { ServerFrame } from "@kithwire/chat-core";
import { Effect } from "effect";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";

type Recipient = ReturnType<
  ReturnType<typeof deliveryFixture>["makeConnection"]
>;

// Every recipient got exactly one encoding, the same object, whose text is
// the frame.
const assertSharedEncoding = (
  recipients: ReadonlyArray<Recipient>,
  frame: ServerFrame,
) => {
  const shared = recipients[0]!.encodings[0];
  assert.isDefined(shared);
  for (const recipient of recipients)
    assert.deepStrictEqual(recipient.encodings, [shared]);
  assert.deepStrictEqual(JSON.parse(shared!.text), frame);
};

describe("broadcast encoding", () => {
  it.effect("encodes a channel broadcast once for all its recipients", () => {
    const fixture = deliveryFixture(3);
    const channel = fixture.channels[0]!.id;
    const frame: ServerFrame = {
      type: "message.deleted",
      id: 7,
      channel_id: channel,
    };
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const recipients = [0, 1, 2].map(fixture.makeConnection);
      for (const recipient of recipients)
        yield* connections.add(recipient.connection, [channel]);
      yield* connections.broadcastToChannel(channel, frame);
      assertSharedEncoding(recipients, frame);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect(
    "encodes a presence update once across the channels it reaches",
    () => {
      const fixture = deliveryFixture(3, 2);
      const [first, second] = fixture.channels.map((c) => c.id);
      const frame: ServerFrame = {
        type: "presence.update",
        user_id: fixture.principals[0]!.userId,
        status: "online",
      };
      return Effect.gen(function* () {
        const connections = yield* Connections;
        const recipients = [1, 2].map(fixture.makeConnection);
        yield* connections.add(recipients[0]!.connection, [first!]);
        yield* connections.add(recipients[1]!.connection, [second!]);
        yield* connections.broadcastToChannels([first!, second!], frame);
        assertSharedEncoding(recipients, frame);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect("encodes the shutdown announcement once", () => {
    const fixture = deliveryFixture(2);
    const channel = fixture.channels[0]!.id;
    return Effect.gen(function* () {
      const connections = yield* Connections;
      const recipients = [0, 1].map(fixture.makeConnection);
      for (const recipient of recipients)
        yield* connections.add(recipient.connection, [channel]);
      yield* connections.announceShutdown;
      assertSharedEncoding(recipients, {
        type: "connection.closing",
        reason: "Server shutting down",
      });
    }).pipe(Effect.provide(fixture.layer));
  });
});
