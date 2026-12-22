import type { ServerFrame } from "@kithwire/chat-core";
import { Clock, Effect } from "effect";
import type { Access, DeliveryAuthorization } from "../auth/access";
import { logFailureCause } from "../observability/failure-cause";
import type { AuthorizationGenerations } from "./authorization-generations";
import {
  type Connection,
  type EncodedFrame,
  encodeFrame,
  SESSION_REVOKED,
  SHUTDOWN_REASON,
} from "./connection";
import type { ConnectionRegistry } from "./connection-registry";
import { closeSession } from "./session-close";
import {
  type RecipientDecision,
  recipientDecision,
} from "./recipient-decision";
import type {
  DeliveryState,
  RecipientScopes,
  RecoveryLimits,
} from "./recovery-book";
import { stateNeedsRecovery } from "./state-families";
import { makeSyncRequest } from "./sync-request";
import {
  makeStateDeliveryRecovery,
  type StateDeliveryRecovery,
} from "./state-delivery-recovery";

// Authorization is read again once when it changes during a broadcast.
const ATTEMPTS = 2;
const WRITES_IN_FLIGHT = 8;

type Scopes = (connection: Connection) => ReadonlyArray<string>;

// The broadcast's frame, encoded on its first write and shared by every
// recipient after it.
interface Outgoing {
  readonly frame: ServerFrame;
  readonly encoded: () => EncodedFrame;
}

const outgoing = (frame: ServerFrame): Outgoing => {
  let encoded: EncodedFrame | undefined;
  return { frame, encoded: () => (encoded ??= encodeFrame(frame)) };
};

// The channel a client must sync when it misses this frame, for frames that
// are persisted (the client can fetch them again).
const persistedChannelOf = (frame: ServerFrame): string | undefined => {
  switch (frame.type) {
    case "message.new":
    case "message.updated":
    case "message.deleted":
    case "card.actioned":
      return frame.channel_id;
    default:
      return undefined;
  }
};

const reachesAny =
  (registry: ConnectionRegistry, scopes: Scopes) => (connection: Connection) =>
    registry.contains(connection) &&
    scopes(connection).some((id) => registry.isParticipant(connection, id));

// Acts on one recipient's decision; true when it should be tried again.
const actOn = Effect.fnUntraced(function* (
  decision: RecipientDecision,
  connection: Connection,
  { frame, encoded }: Outgoing,
  state: DeliveryState | undefined,
) {
  if (decision === "revoke")
    yield* closeSession(connection, SESSION_REVOKED, "delivery");
  if (decision !== "send") return decision === "retry";
  // Chosen before `attempted`, which settles a missing join.
  const recipientFrame = state?.frameFor(connection) ?? frame;
  state?.attempted(connection);
  yield* connection.sendEncoded(
    recipientFrame === frame ? encoded() : encodeFrame(recipientFrame),
  );
  return false;
});

// Writes the frame to each recipient its authorization allows; returns the
// recipients to try again.
const makeWriteAll = (registry: ConnectionRegistry) =>
  Effect.fnUntraced(function* (
    recipients: ReadonlyArray<Connection>,
    frame: Outgoing,
    authorization: DeliveryAuthorization,
    isCurrent: (connection: Connection, channelId: string) => boolean,
    scopes: Scopes,
    state: DeliveryState | undefined,
  ) {
    const retry: Connection[] = [];
    const writeTo = Effect.fnUntraced(
      function* (connection: Connection) {
        if (!registry.contains(connection) || (state && !state.current()))
          return;
        const decision = recipientDecision(
          authorization,
          {
            principal: connection.principal,
            channels: scopes(connection),
            isParticipant: (id) => registry.isParticipant(connection, id),
            isCurrent: (id) => isCurrent(connection, id),
          },
          // Read per write: a recipient queued behind slow writes may expire
          // after the authorization read.
          yield* Clock.currentTimeMillis,
        );
        if (yield* actOn(decision, connection, frame, state))
          retry.push(connection);
      },
      Effect.catchCause((cause) =>
        logFailureCause("Socket recipient delivery failed", cause),
      ),
    );
    yield* Effect.forEach(recipients, writeTo, {
      discard: true,
      concurrency: WRITES_IN_FLIGHT,
    });
    return retry;
  });

// One authorization read and one write per recipient; returns the
// recipients to try again.
const makeAttempt = (
  registry: ConnectionRegistry,
  access: Access["Service"],
  generations: AuthorizationGenerations,
) => {
  const writeAll = makeWriteAll(registry);
  return Effect.fnUntraced(function* (
    recipients: ReadonlyArray<Connection>,
    frame: Outgoing,
    channelIds: ReadonlyArray<string>,
    scopes: Scopes,
    state: DeliveryState | undefined,
  ) {
    const versions = generations.snapshotAll(
      recipients.map((c) => c.principal.applicationId),
      channelIds,
    );
    const authorization = yield* access
      .delivery(
        recipients.map((c) => c.principal),
        channelIds,
      )
      .pipe(
        Effect.catchCause((cause) =>
          logFailureCause("Socket broadcast authorization failed", cause),
        ),
      );
    if (!authorization) return recipients.filter((c) => registry.contains(c));
    return yield* writeAll(
      recipients,
      frame,
      authorization,
      (connection, id) =>
        versions.unchanged(connection.principal.applicationId, id),
      scopes,
      state,
    );
  });
};

// What becomes of recipients still unsent after every attempt; returns those
// state recovery should retry.
const makeUnsentSettlement = (
  registry: ConnectionRegistry,
  generations: AuthorizationGenerations,
) => {
  const requestSync = makeSyncRequest(registry, generations);
  return Effect.fnUntraced(function* (
    unsent: ReadonlyArray<Connection>,
    frame: ServerFrame,
    scopes: Scopes,
    state: DeliveryState | undefined,
  ): Effect.fn.Return<ReadonlyArray<Connection>> {
    const reachable = unsent.filter(reachesAny(registry, scopes));
    if (reachable.length === 0 || (state && !state.current())) return [];
    if (state && stateNeedsRecovery(frame)) return reachable;
    const channelId = persistedChannelOf(frame);
    if (channelId !== undefined) {
      yield* requestSync(
        reachable,
        channelId,
        Effect.logWarning(
          "Socket frame undelivered after authorization retries; reconnect required",
        ).pipe(
          Effect.annotateLogs({
            recipients: reachable.length,
            attempts: ATTEMPTS,
            frameType: frame.type,
          }),
        ),
      );
      return [];
    }
    // Reconnecting would cancel Agent Streams and turn an authorization
    // burst into a connection storm.
    yield* Effect.logWarning(
      "Socket frame undelivered after authorization retries; transient frame dropped",
    ).pipe(
      Effect.annotateLogs({
        recipients: reachable.length,
        attempts: ATTEMPTS,
        frameType: frame.type,
      }),
    );
    return [];
  });
};

// Each socket hears a presence frame through the channels it shares with it.
const presenceRecipients = (
  registry: ConnectionRegistry,
  channelIds: ReadonlyArray<string>,
) => {
  const recipients = new Map<Connection, string[]>();
  for (const id of channelIds)
    for (const connection of registry.channelRecipients(id)) {
      const channels = recipients.get(connection) ?? [];
      channels.push(id);
      recipients.set(connection, channels);
    }
  return recipients;
};

// Writes one frame to its recipients, retrying while authorization changes;
// returns the recipients state recovery should retry.
const makeSendAll = (
  registry: ConnectionRegistry,
  access: Access["Service"],
  generations: AuthorizationGenerations,
) => {
  const attempt = makeAttempt(registry, access, generations);
  const settleUnsent = makeUnsentSettlement(registry, generations);
  return Effect.fnUntraced(
    function* (
      recipients: ReadonlyArray<Connection>,
      frame: ServerFrame,
      channelIds: ReadonlyArray<string>,
      recipientChannels: RecipientScopes | undefined,
      state: DeliveryState | undefined,
    ): Effect.fn.Return<ReadonlyArray<Connection>> {
      if (state && !state.current()) return [];
      const scopes = (connection: Connection) =>
        recipientChannels?.get(connection) ?? channelIds;
      const shared = outgoing(frame);
      let unsent = recipients;
      for (let i = 0; i < ATTEMPTS && unsent.length > 0; i++)
        unsent = yield* attempt(unsent, shared, channelIds, scopes, state);
      return yield* settleUnsent(unsent, frame, scopes, state);
    },
    (effect, recipients, _frame, _channels, _scopes, state) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          logFailureCause("Socket broadcast failed", cause).pipe(
            Effect.as(
              state?.current()
                ? recipients.filter((c) => !state.wasAttempted(c))
                : [],
            ),
          ),
        ),
      ),
  );
};

// Writes a frame with state recovery: the frame is retained before its first
// write, and a write interrupted midway gives the retention back.
const makeDeliver =
  (sendAll: ReturnType<typeof makeSendAll>, recovery: StateDeliveryRecovery) =>
  (
    recipients: ReadonlyArray<Connection>,
    frame: ServerFrame,
    channels: ReadonlyArray<string>,
    scopes?: RecipientScopes,
  ) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const state = yield* recovery.begin(
          frame,
          channels,
          recipients,
          scopes,
        );
        yield* restore(
          sendAll(recipients, frame, channels, scopes, state).pipe(
            Effect.flatMap((remaining) =>
              recovery.finishInitial(state, remaining),
            ),
          ),
        ).pipe(Effect.onInterrupt(() => recovery.cancel(state)));
      }),
    );

// Every broadcast checks current authority and writes only to
// sockets whose session and membership allow it. Recipients the frame could
// not reach are retried (state frames), told to sync (persisted frames) or
// skipped (transient frames).
export const makeBroadcastDelivery = (
  registry: ConnectionRegistry,
  access: Access["Service"],
  generations: AuthorizationGenerations,
  limits?: RecoveryLimits,
) =>
  Effect.gen(function* () {
    const sendAll = makeSendAll(registry, access, generations);
    const recovery = yield* makeStateDeliveryRecovery(
      registry,
      sendAll,
      limits,
    );
    const deliver = makeDeliver(sendAll, recovery);
    const allConnections = (
      write: (connection: Connection) => Effect.Effect<void>,
    ) =>
      Effect.suspend(() =>
        Effect.forEach(registry.allConnections(), write, {
          concurrency: WRITES_IN_FLIGHT,
          discard: true,
        }),
      );

    return {
      deliverToRecipients: (
        channelId: string,
        recipients: ReadonlyArray<Connection>,
        frame: ServerFrame,
      ) => deliver(recipients, frame, [channelId]),
      broadcastToChannel: (channelId: string, frame: ServerFrame) =>
        deliver(registry.channelRecipients(channelId), frame, [channelId]),
      broadcastToChannelExcept: (
        channelId: string,
        exceptUserId: string,
        frame: ServerFrame,
      ) =>
        deliver(registry.channelRecipients(channelId, exceptUserId), frame, [
          channelId,
        ]),
      broadcastToChannels: (
        ids: ReadonlyArray<string>,
        frame: Extract<ServerFrame, { type: "presence.update" }>,
      ) =>
        Effect.suspend(() => {
          const channelIds = [...new Set(ids)];
          const recipients = presenceRecipients(registry, channelIds);
          return recipients.size > 0
            ? deliver([...recipients.keys()], frame, channelIds, recipients)
            : Effect.void;
        }),
      // Transport control with no user or channel data: shutdown must not
      // wait for authorization reads against a slow or unavailable database.
      announceShutdown: Effect.suspend(() => {
        const closing = encodeFrame({
          type: "connection.closing",
          reason: SHUTDOWN_REASON,
        });
        return allConnections((connection) => connection.sendEncoded(closing));
      }),
      closeAll: (code: number, reason: string) =>
        allConnections((connection) => connection.close(code, reason)),
      pruneRecovery: recovery.prune,
      recoveryStats: recovery.stats,
    };
  });
