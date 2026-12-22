import type { Connection } from "./connection";
import type { ConnectionRegistry } from "./connection-registry";

interface Counter {
  version: number;
}
interface ApplicationCounter extends Counter {
  connections: number;
  channels: Map<string, Counter>;
}
// The generation of one channel of one application when it was read. The
// counters' identity also fences a scope that was removed and created again.
interface Snapshot {
  readonly appId: string;
  readonly app: ApplicationCounter;
  readonly appVersion: number;
  readonly channelId: string;
  readonly channel: Counter;
  readonly channelVersion: number;
}

const sameGeneration = (a: Snapshot, b: Snapshot) =>
  a.app === b.app &&
  a.appVersion === b.appVersion &&
  a.channel === b.channel &&
  a.channelVersion === b.channelVersion;

// Authorization generations of some channels as one caller read them.
export interface AuthorizationGuard {
  // No change to the channel was processed since; with a connection, it is
  // also still in the channel.
  isCurrent(channelId: string, connection?: Connection): boolean;
  // isCurrent, and this caller is the first to claim this socket's
  // capabilities refresh for this generation of the channel.
  claimCapability(channelId: string, connection: Connection): boolean;
}

// Counts processed authorization changes per connected application and
// channel, so a writer can tell that authority changed since it read it.
// The same invalidation also fences shared authorization snapshots, even
// without a connected scope. Changes still in transit have the notification
// latency window documented; session revocation has its own
// ingress state and 60-second sweep (ws/session-revocation.ts).
export class AuthorizationGenerations {
  private readonly applications = new Map<string, ApplicationCounter>();
  // connection id → its application
  private readonly registered = new Map<string, string>();
  // The generation each socket was last sent capabilities for, per channel:
  // a stamp, not authority. Bound to registered socket/channel scopes.
  private readonly capabilities = new Map<Connection, Map<string, Snapshot>>();

  constructor(
    private readonly registry: ConnectionRegistry,
    private readonly invalidateSnapshots: (
      app: string,
      channelId?: string,
    ) => void = () => {},
  ) {}

  add(connection: Connection): void {
    const app = connection.principal.applicationId;
    if (this.registered.has(connection.id)) return;
    this.registered.set(connection.id, app);
    const state = this.applications.get(app) ?? {
      version: 0,
      connections: 0,
      channels: new Map(),
    };
    state.connections++;
    this.applications.set(app, state);
  }

  // `channels` are the ones the socket heard: only they can have lost their
  // last listener of the application. Scanning every channel of the
  // application instead made a mass disconnect quadratic.
  remove(connection: Connection, channels: Iterable<string>): void {
    this.capabilities.delete(connection);
    const app = this.registered.get(connection.id);
    if (!app) return;
    this.registered.delete(connection.id);
    const state = this.applications.get(app);
    if (!state) return;
    if (--state.connections === 0) this.applications.delete(app);
    else this.forgetUnheard(state, app, channels);
  }

  // Forgets channels of the application nobody connected hears any more.
  prune(app: string): void {
    const state = this.applications.get(app);
    if (!state) return;
    this.forgetUnheard(state, app, [...state.channels.keys()]);
    this.pruneCapabilities(app);
  }

  // False when nobody of the application (in the channel) is connected.
  invalidate(appId: string, channelId?: string): boolean {
    this.invalidateSnapshots(appId, channelId);
    const app = this.applications.get(appId);
    if (!app) return false;
    const counter = channelId
      ? this.channelCounter(app, appId, channelId)
      : app;
    if (!counter) return false;
    counter.version++;
    return true;
  }

  // Whether someone of the application (in the channel) is connected.
  hasScope(app: string, channelId?: string): boolean {
    return (
      this.applications.has(app) &&
      (!channelId || this.registry.hasChannelRecipients(channelId, app))
    );
  }

  // The generations of these channels for these applications, now.
  snapshotAll(
    appIds: ReadonlyArray<string>,
    channelIds: ReadonlyArray<string>,
  ): { unchanged(app: string, channelId: string): boolean } {
    const taken = new Map(
      [...new Set(appIds)].map((app) => [
        app,
        new Map(channelIds.map((id) => [id, this.snapshot(app, id)])),
      ]),
    );
    return {
      unchanged: (app, channelId) =>
        this.unchanged(taken.get(app)?.get(channelId)),
    };
  }

  guard(appId: string, channelIds: ReadonlyArray<string>): AuthorizationGuard {
    const versions = new Map(
      [...new Set(channelIds)].map((id) => [id, this.snapshot(appId, id)]),
    );
    const isCurrent = (id: string, connection?: Connection) =>
      this.unchanged(versions.get(id)) &&
      (!connection || this.registry.isParticipant(connection, id));
    return {
      isCurrent,
      claimCapability: (id, connection) =>
        isCurrent(id, connection) &&
        this.claimCapability(connection, id, versions.get(id)),
    };
  }

  private snapshot(appId: string, channelId: string): Snapshot | undefined {
    const app = this.applications.get(appId);
    const channel = app && this.channelCounter(app, appId, channelId);
    if (!app || !channel) return undefined;
    return {
      appId,
      app,
      appVersion: app.version,
      channelId,
      channel,
      channelVersion: channel.version,
    };
  }

  private unchanged(captured: Snapshot | undefined): captured is Snapshot {
    return (
      captured !== undefined &&
      this.applications.get(captured.appId) === captured.app &&
      captured.app.version === captured.appVersion &&
      captured.app.channels.get(captured.channelId) === captured.channel &&
      captured.channel.version === captured.channelVersion
    );
  }

  // True once per socket, channel and generation.
  private claimCapability(
    connection: Connection,
    id: string,
    captured: Snapshot | undefined,
  ): boolean {
    if (!this.unchanged(captured)) return false;
    const channels =
      this.capabilities.get(connection) ?? new Map<string, Snapshot>();
    const previous = channels.get(id);
    if (previous && sameGeneration(previous, captured)) return false;
    channels.set(id, captured);
    this.capabilities.set(connection, channels);
    return true;
  }

  private channelCounter(
    app: ApplicationCounter,
    appId: string,
    id: string,
  ): Counter | undefined {
    if (!this.registry.hasChannelRecipients(id, appId)) return undefined;
    const channel = app.channels.get(id) ?? { version: 0 };
    app.channels.set(id, channel);
    return channel;
  }

  private forgetUnheard(
    state: ApplicationCounter,
    app: string,
    channels: Iterable<string>,
  ): void {
    for (const id of channels)
      if (
        state.channels.has(id) &&
        !this.registry.hasChannelRecipients(id, app)
      )
        state.channels.delete(id);
  }

  private pruneCapabilities(app: string): void {
    for (const [connection, channels] of this.capabilities) {
      if (connection.principal.applicationId !== app) continue;
      for (const id of channels.keys())
        if (!this.registry.isParticipant(connection, id)) channels.delete(id);
      if (channels.size === 0) this.capabilities.delete(connection);
    }
  }
}
