import type { CacheStorage } from "@kithwire/chat-core";

/** A key/value cache for processes with nothing to persist (scripts, an Agent). */
export class MemoryStorage implements CacheStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  getAllKeys() {
    return [...this.map.keys()];
  }
}
