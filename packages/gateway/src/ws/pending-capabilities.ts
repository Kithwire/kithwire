import type { Connection } from "./connection";

// What changed for one application since its last capability refresh: some
// channels or all of them (undefined), for some sockets or all (undefined).
export interface CapabilityChange {
  channels: Set<string> | undefined;
  targets: Set<Connection> | undefined;
}

const retainWhere = <A>(set: Set<A> | undefined, keep: (a: A) => boolean) => {
  if (set) for (const item of set) if (!keep(item)) set.delete(item);
};

// Coalesces authorization changes and member joins per application until
// the refresh worker takes them, so a burst costs one refresh per application.
export class PendingCapabilities {
  private readonly changes = new Map<string, CapabilityChange>();

  // Authority changed for every socket of the application, in one channel or
  // in all of them.
  invalidated(app: string, channelId?: string): void {
    const previous = this.changes.get(app);
    if (!previous) {
      this.changes.set(app, {
        channels: channelId ? new Set([channelId]) : undefined,
        targets: undefined,
      });
      return;
    }
    previous.targets = undefined;
    if (!channelId) previous.channels = undefined;
    else previous.channels?.add(channelId);
  }

  // Sockets that just joined a channel need its capabilities.
  joined(
    app: string,
    channelId: string,
    sockets: ReadonlyArray<Connection>,
  ): void {
    const previous = this.changes.get(app);
    if (!previous) {
      this.changes.set(app, {
        channels: new Set([channelId]),
        targets: new Set(sockets),
      });
      return;
    }
    previous.channels?.add(channelId);
    if (previous.targets)
      for (const socket of sockets) previous.targets.add(socket);
  }

  // Forgets sockets that closed and scopes nobody connected is in.
  prune(
    isConnected: (socket: Connection) => boolean,
    hasScope: (app: string, channelId?: string) => boolean,
  ): void {
    for (const [app, change] of this.changes) {
      if (!hasScope(app)) this.changes.delete(app);
      else {
        retainWhere(change.targets, isConnected);
        retainWhere(change.channels, (channelId) => hasScope(app, channelId));
      }
    }
  }

  drain(): ReadonlyArray<readonly [string, CapabilityChange]> {
    const all = [...this.changes];
    this.changes.clear();
    return all;
  }
}
