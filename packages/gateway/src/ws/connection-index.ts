import type { Connection } from "./connection";

export interface ConnectionEntry {
  readonly connection: Connection;
  // Channel id → the activation of the membership the socket is registered
  // by (migration 021; 0 where unknown).
  readonly channels: Map<string, number>;
  // The membership number current before the socket's last read of its
  // memberships: changes numbered up to it are in `channels`.
  readAt: number;
  // How many membership decisions have reached the socket, so a read of its
  // memberships knows whether one came while it was outstanding.
  decisions: number;
}

// Most users/sessions have one socket. Allocate a set only when another joins.
export class ConnectionIndex {
  private readonly entries = new Map<
    string,
    ConnectionEntry | Set<ConnectionEntry>
  >();

  add(key: string, entry: ConnectionEntry): void {
    const current = this.entries.get(key);
    if (current === undefined) this.entries.set(key, entry);
    else if (current instanceof Set) current.add(entry);
    else if (current !== entry)
      this.entries.set(key, new Set([current, entry]));
  }

  remove(key: string, entry: ConnectionEntry): void {
    const current = this.entries.get(key);
    if (current === entry) this.entries.delete(key);
    else if (
      current instanceof Set &&
      current.delete(entry) &&
      current.size === 1
    ) {
      this.entries.set(key, current.values().next().value!);
    }
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): Iterable<ConnectionEntry> | undefined {
    const current = this.entries.get(key);
    return current === undefined || current instanceof Set
      ? current
      : [current];
  }
}
