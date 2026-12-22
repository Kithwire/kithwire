// Counts only invalidations, so a warm read never allocates registry state.
// Sweeps clear the map; the cap also fences all live readers by advancing epoch.
export const KEY_GENERATION_CAPACITY = 30_000;

export class KeyGenerations {
  private epoch = 0;
  private readonly keys = new Map<string, number>();

  capture(key: string): () => boolean {
    const version = this.keys.get(key) ?? 0;
    const epoch = this.epoch;
    return () => this.epoch === epoch && (this.keys.get(key) ?? 0) === version;
  }

  invalidate(key: string): void {
    if (!this.keys.has(key) && this.keys.size >= KEY_GENERATION_CAPACITY)
      this.clear();
    this.keys.set(key, (this.keys.get(key) ?? 0) + 1);
  }

  clear(): void {
    this.epoch++;
    this.keys.clear();
  }
}
