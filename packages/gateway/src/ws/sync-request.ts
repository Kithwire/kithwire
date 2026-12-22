import {
  isUuid,
  SYNC_RECOVERY_CLOSE_CODE,
  syncRecoveryReason,
} from "@kithwire/chat-core";
import { Effect } from "effect";
import type { AuthorizationGenerations } from "./authorization-generations";
import type { Connection } from "./connection";
import type { ConnectionRegistry } from "./connection-registry";

const CLOSES_IN_FLIGHT = 8;

// Closes sockets that missed a persisted frame of a channel with the sync
// reason (1011 `sync:<channel>`), so they reconnect and fetch what they
// missed; `announce` runs once they are unregistered.
export const makeSyncRequest = (
  registry: ConnectionRegistry,
  generations: AuthorizationGenerations,
) =>
  Effect.fnUntraced(function* (
    connections: ReadonlyArray<Connection>,
    channelId: string,
    announce: Effect.Effect<void> = Effect.void,
  ) {
    if (!isUuid(channelId))
      return yield* Effect.die(
        new Error("A persisted frame names a channel id that is no UUID"),
      );
    // Unregistered before another frame can advance their sync cursor.
    for (const connection of connections) {
      const channels = registry.channelsOf(connection);
      registry.remove(connection);
      generations.remove(connection, channels);
    }
    yield* announce;
    yield* Effect.forEach(
      connections,
      (connection) =>
        connection.close(
          SYNC_RECOVERY_CLOSE_CODE,
          syncRecoveryReason(channelId),
        ),
      { discard: true, concurrency: CLOSES_IN_FLIGHT },
    );
  });

// Requests a sync of every online recipient of the channel; returns how many.
export const makeChannelSyncRequest = (
  registry: ConnectionRegistry,
  generations: AuthorizationGenerations,
) => {
  const requestSync = makeSyncRequest(registry, generations);
  return (channelId: string) =>
    Effect.suspend(() => {
      const recipients = registry.channelRecipients(channelId);
      return requestSync(recipients, channelId).pipe(
        Effect.as(recipients.length),
      );
    });
};
