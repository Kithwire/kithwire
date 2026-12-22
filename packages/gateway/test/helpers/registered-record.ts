import { Effect } from "effect";
import { identityKey } from "../../src/auth/policy";
import { ConnectionSlots } from "../../src/ws/connection-slots";
import { makeConnectionRegistration } from "../../src/ws/connection-registration";
import { RecordSocket } from "./record-socket";
import { makeTestConnection, type TestConnection } from "./test-connection";

// Real registration/frame handling with a programmed socket. Tests explicitly
// close records; no connection scope or adapter participates in their lifetime.
export const registerTestRecord = (connection: TestConnection) =>
  Effect.gen(function* () {
    const socket = new RecordSocket();
    socket.send = (data: string) => {
      Effect.runSync(connection.send(JSON.parse(data)));
    };
    const registration = yield* makeConnectionRegistration;
    const slot = yield* (yield* ConnectionSlots).take(
      identityKey(connection.principal.applicationId, connection.userId),
    );
    const record = registration.create(socket, connection.principal, slot);
    yield* registration.register(record);
    return {
      connection,
      record,
      receive: (raw: string) => Effect.sync(() => socket.emit("message", raw)),
      close: Effect.sync(() => socket.peerClose()),
    };
  });

export const openTestRecord = (userId: string) =>
  makeTestConnection(userId).pipe(Effect.flatMap(registerTestRecord));
