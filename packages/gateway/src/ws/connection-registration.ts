import { Effect } from "effect";
import type { SessionPrincipal } from "../auth/policy";
import {
  makeMembershipLoad,
  makeMembershipRecheck,
} from "./membership-recheck";
import { makeConnectionEvents } from "./connection-events";
import { ConnectionRecord, type RecordServices } from "./connection-record";
import { Connections } from "./connections";
import { makeFrameReceiver } from "./frame-receiver";
import {
  HeartbeatSockets,
  type HeartbeatWebSocket,
} from "./heartbeat-web-socket";
import { SessionExpiry } from "./session-expiry";
import { SocketRuntime } from "./socket-runtime";

export const connectionAnnotations = (record: ConnectionRecord) => ({
  connId: record.id,
  userId: record.userId,
  applicationId: record.principal.applicationId,
});

const makeRecordServices = Effect.gen(function* () {
  const runtime = yield* SocketRuntime;
  const connections = yield* Connections;
  const events = yield* makeConnectionEvents;
  return {
    runtime,
    unregister: connections.removeUnsafe,
    goodbye: (record) =>
      connections.pruneRecovery.pipe(
        Effect.ensuring(events.goodbye(record)),
        Effect.annotateLogs({
          connId: record.id,
          userId: record.userId,
          applicationId: record.principal.applicationId,
        }),
      ),
  } satisfies RecordServices;
});

export const makeConnectionRegistration = Effect.gen(function* () {
  const connections = yield* Connections;
  const load = yield* makeMembershipLoad;
  const recheck = yield* makeMembershipRecheck;
  const expiry = yield* SessionExpiry;
  const heartbeat = yield* HeartbeatSockets;
  const events = yield* makeConnectionEvents;
  const receiver = yield* makeFrameReceiver;
  const services = yield* makeRecordServices;
  let nextId = 0;
  const register = Effect.fnUntraced(function* (record: ConnectionRecord) {
    record.removeExpiry = expiry.addUnsafe(record);
    const { ids, read } = yield* load(record.principal);
    if (record.released) return yield* Effect.interrupt;
    connections.addUnsafe(record, ids, read);
    record.registered = true;
    yield* recheck(record);
    yield* events.established(record);
    record.open(yield* receiver.open(record));
    record.announcePresence(events.presence(record));
  });
  return {
    register,
    create: (
      socket: HeartbeatWebSocket,
      principal: SessionPrincipal,
      releaseSlot: () => void,
    ) => {
      const record = new ConnectionRecord(
        String(++nextId),
        principal,
        socket,
        releaseSlot,
        services,
      );
      socket.once("close", heartbeat.addUnsafe(socket));
      return record;
    },
  };
});
