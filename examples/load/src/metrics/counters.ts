export type CounterSnapshot = Record<string, number>;

export class Counters {
  private readonly values = new Map<string, number>();

  add(key: string, amount = 1): void {
    this.values.set(key, (this.values.get(key) ?? 0) + amount);
  }

  get(key: string): number {
    return this.values.get(key) ?? 0;
  }

  /** The sum of every counter whose key starts with `prefix`. */
  sumPrefix(prefix: string): number {
    let total = 0;
    for (const [key, value] of this.values)
      if (key.startsWith(prefix)) total += value;
    return total;
  }

  merge(snapshot: CounterSnapshot): void {
    for (const [key, value] of Object.entries(snapshot)) this.add(key, value);
  }

  snapshot(): CounterSnapshot {
    return Object.fromEntries(
      [...this.values.entries()].sort(([a], [b]) => a.localeCompare(b)),
    );
  }
}
