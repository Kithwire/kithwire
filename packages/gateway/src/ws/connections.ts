import type { Revocation } from "./pending-revocations";
import { AuthorizationSnapshots } from "../auth/authorization-snapshots";
import {
  RevokedSessions,
  type RevocationState,
} from "../auth/revoked-sessions";
import type { ServerFrame } from "@kithwire/chat-core";
import { Context, Effect, Layer, type Scope } from "effect";
import { Access } from "../auth/access";
import { Metrics } from "../observability/metrics";
import {
  AuthorizationGenerations,
  type AuthorizationGuard,
} from "./authorization-generations";
import { makeBroadcastDelivery } from "./broadcast-delivery";
import type { Connection, UserIdentity } from "./connection";
import { ConnectionRegistry, type MembershipRead } from "./connection-registry";
import { MembershipOrder } from "../fanout/membership-order";
import { makeSyncRequest, makeChannelSyncRequest } from "./sync-request";

// A membership's activation and its joined_at, the catch-up cursor.
export interface MembershipJoin {
  readonly activation: number;
  readonly joinedAt: string;
}

type JoinHandler = (
  applicationId: string,
  channelId: string,
  joined: ReadonlyArray<Connection>,
  joinedAt: string | undefined,
) => Effect.Effect<void>;

// Who is told when sockets join a channel, for as long as their scope lives.
const makeJoinWatchers = () => {
  const handlers = new Set<JoinHandler>();
  return {
    watch: (handler: JoinHandler) =>
      Effect.acquireRelease(
        Effect.sync(() => handlers.add(handler)),
        () => Effect.sync(() => handlers.delete(handler)),
      ).pipe(Effect.asVoid),
    notify: Effect.fnUntraced(function* (
      applicationId: string,
      channelId: string,
      joined: ReadonlyArray<Connection>,
      joinedAt: string | undefined,
    ) {
      if (joined.length === 0) return;
      for (const handler of handlers)
        yield* handler(applicationId, channelId, joined, joinedAt);
    }),
  };
};

// Who is registered and in which channels.
const membershipOf = (
  registry: ConnectionRegistry,
  generations: AuthorizationGenerations,
  pruneRecovery: Effect.Effect<void>,
  revoked: RevocationState,
) => {
  const addUnsafe = (
    connection: Connection,
    channelIds: ReadonlyArray<string>,
    read?: MembershipRead,
  ) => {
    revoked.trust(connection.principal);
    registry.add(connection, channelIds, read);
    generations.add(connection);
  };
  const removeUnsafe = (connection: Connection) => {
    if (!registry.contains(connection)) return;
    const channels = registry.channelsOf(connection);
    registry.remove(connection);
    generations.remove(connection, channels);
  };
  return {
    addUnsafe,
    removeUnsafe,
    pruneRecovery,
    add: (connection: Connection, ids: ReadonlyArray<string>) =>
      Effect.sync(() => addUnsafe(connection, ids)),
    remove: (connection: Connection) =>
      Effect.sync(() => removeUnsafe(connection)).pipe(
        Effect.andThen(pruneRecovery),
      ),
    removeChannelMember: (
      channelId: string,
      user: UserIdentity,
      activation?: number,
      asOf?: number,
    ) =>
      Effect.sync(() => {
        const removed = registry.removeChannelMember(
          channelId,
          user,
          activation,
          asOf,
        );
        generations.invalidate(user.applicationId, channelId);
        generations.prune(user.applicationId);
        return removed;
      }).pipe(Effect.tap(() => pruneRecovery)),
    channelsOf: (connection: Connection) =>
      Effect.sync(() => registry.channelsOf(connection)),
    affected: (revocation: Revocation) =>
      Effect.sync(() => registry.affected(revocation)),
    allConnections: Effect.sync(() => registry.allConnections()),
    totalConnections: Effect.sync(() => registry.size()),
    isUserOnline: (user: UserIdentity) =>
      Effect.sync(() => registry.isUserOnline(user)),
  };
};

// A socket's own reads of its memberships.
const socketReadsOf = (
  registry: ConnectionRegistry,
  generations: AuthorizationGenerations,
  pruneRecovery: Effect.Effect<void>,
) => ({
  membershipDecisions: (connection: Connection) =>
    registry.decisionsOf(connection),
  reconcileMemberships: (
    connection: Connection,
    read: MembershipRead,
    decisions: number,
  ) =>
    Effect.suspend(() => {
      const left = registry.reconcile(connection, read, decisions);
      if (left === undefined) return Effect.succeed(false);
      const app = connection.principal.applicationId;
      for (const channelId of left) generations.invalidate(app, channelId);
      generations.prune(app);
      return pruneRecovery.pipe(Effect.as(true));
    }),
});

// The authorization generations processed changes advance.
const authorizationOf = (generations: AuthorizationGenerations) => ({
  invalidateAuthorization: (app: string, channelId?: string) =>
    Effect.sync(() => generations.invalidate(app, channelId)),
  authorizationScopes: Effect.succeed((app: string, channelId?: string) =>
    generations.hasScope(app, channelId),
  ),
  authorizationGuard: (app: string, channelIds: ReadonlyArray<string>) =>
    Effect.sync(() => generations.guard(app, channelIds)),
});

// Who is connected and who hears what; the maps are in connection-registry.ts.
export class Connections extends Context.Service<
  Connections,
  {
    hasChannel(channelId: string): boolean;
    channelIds(): Iterable<string>;
    // The order membership changes apply in, shared by the notifier and
    // socket setup.
    readonly membershipOrder: MembershipOrder;
    // `read` is what the socket's setup read, when it read Postgres.
    addUnsafe(
      connection: Connection,
      ids: ReadonlyArray<string>,
      read?: MembershipRead,
    ): void;
    removeUnsafe(connection: Connection): void;
    readonly pruneRecovery: Effect.Effect<void>;
    add(
      connection: Connection,
      channelIds: ReadonlyArray<string>,
    ): Effect.Effect<void>;
    remove(connection: Connection): Effect.Effect<void>;
    watchChannelJoins(
      handler: JoinHandler,
    ): Effect.Effect<void, never, Scope.Scope>;
    // A join of the membership activated as `joined.activation`; its
    // `joinedAt` cursor enables catch-up. A change numbered `asOf` leaves
    // alone the sockets whose last read had it already.
    addChannelMember(
      channelId: string,
      user: UserIdentity,
      joined?: MembershipJoin,
      asOf?: number,
    ): Effect.Effect<void>;
    // The departure of the membership activated as `activation` (any, when
    // unknown). Returns the connections removed from the channel.
    removeChannelMember(
      channelId: string,
      user: UserIdentity,
      activation?: number,
      asOf?: number,
    ): Effect.Effect<ReadonlyArray<Connection>>;
    // How many membership decisions have reached the connection.
    membershipDecisions(connection: Connection): number;
    // Makes the connection's channels exactly what `read` found, in one
    // step, unless a membership decision reached it since it had
    // `decisions`; whether it did.
    reconcileMemberships(
      connection: Connection,
      read: MembershipRead,
      decisions: number,
    ): Effect.Effect<boolean>;
    channelsOf(connection: Connection): Effect.Effect<ReadonlySet<string>>;
    affected(revocation: Revocation): Effect.Effect<ReadonlyArray<Connection>>;
    readonly allConnections: Effect.Effect<ReadonlyArray<Connection>>;
    readonly totalConnections: Effect.Effect<number>;
    invalidateAuthorization(
      applicationId: string,
      channelId?: string,
    ): Effect.Effect<boolean>;
    // Whether someone of the application (in the channel) is connected, read
    // when the returned function is called.
    readonly authorizationScopes: Effect.Effect<
      (applicationId: string, channelId?: string) => boolean
    >;
    authorizationGuard(
      applicationId: string,
      channelIds: ReadonlyArray<string>,
    ): Effect.Effect<AuthorizationGuard>;
    isUserOnline(user: UserIdentity): Effect.Effect<boolean>;
    broadcastToChannels(
      channelIds: ReadonlyArray<string>,
      frame: Extract<ServerFrame, { type: "presence.update" }>,
    ): Effect.Effect<void>;
    deliverToRecipients(
      channelId: string,
      recipients: ReadonlyArray<Connection>,
      frame: ServerFrame,
    ): Effect.Effect<void>;
    requestRecipientsSync(
      channelId: string,
      recipients: ReadonlyArray<Connection>,
    ): Effect.Effect<void>;
    broadcastToChannel(
      channelId: string,
      frame: ServerFrame,
    ): Effect.Effect<void>;
    broadcastToChannelExcept(
      channelId: string,
      exceptUserId: string,
      frame: ServerFrame,
    ): Effect.Effect<void>;
    // Closes the channel's online recipients with the sync-recovery close
    // (1011 `sync:<channel>`), for messages they missed; returns how many.
    requestChannelSync(channelId: string): Effect.Effect<number>;
    // Tells every client the gateway is shutting down.
    readonly announceShutdown: Effect.Effect<void>;
    closeAll(code: number, reason: string): Effect.Effect<void>;
  }
>()("@kithwire/gateway/ws/Connections") {
  static readonly layer = Layer.effect(
    Connections,
    Effect.gen(function* () {
      const metrics = yield* Metrics;
      const registry = new ConnectionRegistry();
      const snapshots = yield* AuthorizationSnapshots;
      const revoked = yield* RevokedSessions;
      const generations = new AuthorizationGenerations(
        registry,
        snapshots.invalidate,
      );
      metrics.registerGauge({
        name: "kithwire_ws_connections",
        help: "Active WebSocket connections",
        read: () => registry.size(),
      });
      const delivery = yield* makeBroadcastDelivery(
        registry,
        yield* Access,
        generations,
      );
      const joins = makeJoinWatchers();

      return Connections.of({
        membershipOrder: new MembershipOrder(),
        hasChannel: (id) => registry.hasChannel(id),
        channelIds: () => registry.channelIds(),
        ...membershipOf(registry, generations, delivery.pruneRecovery, revoked),
        ...socketReadsOf(registry, generations, delivery.pruneRecovery),
        watchChannelJoins: joins.watch,
        addChannelMember: (channelId, user, joined, asOf) =>
          Effect.suspend(() =>
            joins.notify(
              user.applicationId,
              channelId,
              registry.addChannelMember(
                channelId,
                user,
                joined?.activation,
                asOf,
              ),
              joined?.joinedAt,
            ),
          ),
        ...authorizationOf(generations),
        deliverToRecipients: delivery.deliverToRecipients,
        requestRecipientsSync: (channelId, recipients) =>
          makeSyncRequest(registry, generations)(recipients, channelId),
        broadcastToChannel: delivery.broadcastToChannel,
        broadcastToChannelExcept: delivery.broadcastToChannelExcept,
        broadcastToChannels: delivery.broadcastToChannels,
        requestChannelSync: makeChannelSyncRequest(registry, generations),
        announceShutdown: delivery.announceShutdown,
        closeAll: delivery.closeAll,
      });
    }),
  );
}
