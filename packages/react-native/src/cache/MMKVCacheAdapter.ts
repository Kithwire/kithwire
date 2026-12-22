import type { CacheStorage } from "@kithwire/chat-core";

/** The subset of a react-native-mmkv `MMKV` instance the adapter uses. */
export interface MMKVLike {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
  getAllKeys(): string[];
}

function isMMKVLike(value: unknown): value is MMKVLike {
  if (typeof value !== "object" || value === null) return false;
  return ["getString", "set", "delete", "getAllKeys"].every(
    (method) => typeof Reflect.get(value, method) === "function",
  );
}

/** Persists the client cache in MMKV. Use `MemoryCacheAdapter` when nothing should persist. */
export class MMKVCacheAdapter implements CacheStorage {
  private readonly mmkv: MMKVLike;

  constructor(mmkv: MMKVLike) {
    if (!isMMKVLike(mmkv))
      throw new TypeError(
        "MMKVCacheAdapter needs an MMKV instance; use MemoryCacheAdapter for in-memory storage",
      );
    this.mmkv = mmkv;
  }

  getItem(key: string): string | null {
    return this.mmkv.getString(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.mmkv.set(key, value);
  }

  removeItem(key: string): void {
    this.mmkv.delete(key);
  }

  getAllKeys(): string[] {
    return this.mmkv.getAllKeys();
  }
}
