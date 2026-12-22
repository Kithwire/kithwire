import { assert, beforeAll, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { ChannelRepository } from "../src/db/channels";
import { makeConnectionRegistration } from "../src/ws/connection-registration";
import { Connections } from "../src/ws/connections";
import { SocketRuntime } from "../src/ws/socket-runtime";
import { Streams } from "../src/ws/streams";
import { resetDatabase } from "./helpers/database";
import { captureLogs } from "./helpers/effect-logs";
import { RecordSocket } from "./helpers/record-socket";
import { recordServices } from "./helpers/record-services";
import { makeTestConnection, nextFrameOfType } from "./helpers/test-connection";

beforeAll(resetDatabase);
it.effect("announces offline presence even when Stream goodbye dies", () => {
  const logs = captureLogs();
  return Effect.gen(function* () {
    const sender = yield* makeTestConnection("goodbye-sender");
    const observer = yield* makeTestConnection("goodbye-observer");
    const channels = yield* ChannelRepository;
    const channel = yield* channels.create(
      "goodbye",
      {},
      [
        { userId: sender.userId, role: "member" },
        { userId: observer.userId, role: "member" },
      ],
      "default",
    );
    const connections = yield* Connections;
    yield* connections.add(observer, [String(channel.id)]);
    const streams = yield* Streams;
    const registration = yield* makeConnectionRegistration.pipe(
      Effect.provideService(Streams, {
        ...streams,
        disconnected: () => Effect.die(new Error("private Stream failure")),
      }),
    );
    const socket = new RecordSocket();
    const record = registration.create(socket, sender.principal, () => {});
    yield* registration.register(record);
    const runtime = yield* SocketRuntime;
    yield* runtime.size.pipe(Effect.repeat({ until: (size) => size === 0 }));
    socket.peerClose();
    yield* runtime.size.pipe(Effect.repeat({ until: (size) => size === 0 }));
    yield* TestClock.adjust("30 seconds");
    const offline = yield* nextFrameOfType(
      observer,
      "presence.update",
      (frame) => frame.status === "offline",
    );
    assert.strictEqual(offline.user_id, sender.userId);
    const failures = logs.entries.filter(
      (entry) =>
        entry.message === "WebSocket Stream cleanup failed" && entry.cause,
    );
    assert.lengthOf(failures, 1);
    assert.strictEqual(failures[0]!.annotations["connId"], record.id);
    assert.strictEqual(failures[0]!.annotations["applicationId"], "default");
    yield* connections.remove(observer);
  }).pipe(Effect.provide(recordServices), Effect.provide(logs.layer));
});
