import type { CacheStorage } from "./types";

/**
 * In-memory `CacheStorage`: for SSR, tests, and apps that do not persist.
 * Unanswered sends kept in it are replayed across reconnects, not restarts.
 */
export class MemoryCacheAdapter implements CacheStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  getAllKeys(): string[] {
    return [...this.values.keys()];
  }
}
