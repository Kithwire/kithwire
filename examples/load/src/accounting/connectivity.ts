import type { ConnectivityRecord } from "./records";

export class Connectivity {
  private readonly changes = new Map<string, ConnectivityRecord[]>();

  record(change: ConnectivityRecord): void {
    const history = this.changes.get(change.userId) ?? [];
    history.push(change);
    history.sort((a, b) => a.at - b.at);
    this.changes.set(change.userId, history);
  }

  isOffline(userId: string): boolean {
    return this.changes.get(userId)?.at(-1)?.online === false;
  }

  wasOffline(userId: string, from: number, through: number): boolean {
    let online = true;
    for (const change of this.changes.get(userId) ?? []) {
      if (change.at > through) break;
      if (change.at <= from) online = change.online;
      else if (!online || !change.online) return true;
    }
    return !online;
  }

  prune(before: number): void {
    for (const history of this.changes.values()) {
      const next = history.findIndex((change) => change.at >= before);
      const keep = next === -1 ? history.length - 1 : Math.max(0, next - 1);
      history.splice(0, keep);
    }
  }
}
