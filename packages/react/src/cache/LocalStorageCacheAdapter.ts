import type { CacheStorage } from "@kithwire/chat-core";

/** A browser storage call that threw (quota exceeded, storage disabled, privacy mode). */
export interface StorageFailure {
  operation: "getItem" | "setItem" | "removeItem" | "getAllKeys";
  key?: string;
  cause: unknown;
}

export interface LocalStorageCacheAdapterOptions {
  /**
   * Told about every failed storage call. The adapter then behaves like an
   * empty cache for that call, so a full or disabled storage never breaks
   * the client. Defaults to a console warning.
   */
  onError?: (failure: StorageFailure) => void;
  /** Defaults to `window.localStorage`, read at each call. */
  storage?: () => Storage;
}

const warn = (failure: StorageFailure) =>
  console.warn(
    `Kithwire cache: localStorage.${failure.operation} failed`,
    failure.cause,
  );

/** Persists the client cache in `localStorage`. Use `MemoryCacheAdapter` during SSR. */
export class LocalStorageCacheAdapter implements CacheStorage {
  private readonly onError: (failure: StorageFailure) => void;
  private readonly storage: () => Storage;

  constructor(options: LocalStorageCacheAdapterOptions = {}) {
    this.onError = options.onError ?? warn;
    this.storage = options.storage ?? (() => globalThis.localStorage);
  }

  private attempt<T>(
    operation: StorageFailure["operation"],
    key: string | undefined,
    run: (storage: Storage) => T,
    fallback: T,
  ): T {
    try {
      return run(this.storage());
    } catch (cause) {
      this.onError({ operation, key, cause });
      return fallback;
    }
  }

  getItem(key: string): string | null {
    return this.attempt("getItem", key, (s) => s.getItem(key), null);
  }

  setItem(key: string, value: string): void {
    this.attempt("setItem", key, (s) => s.setItem(key, value), undefined);
  }

  removeItem(key: string): void {
    this.attempt("removeItem", key, (s) => s.removeItem(key), undefined);
  }

  getAllKeys(): string[] {
    return this.attempt(
      "getAllKeys",
      undefined,
      (s) =>
        Array.from({ length: s.length }, (_, index) => s.key(index)).filter(
          (key): key is string => key !== null,
        ),
      [],
    );
  }
}

/** In-memory adapter for SSR and tests. */
export { MemoryCacheAdapter } from "@kithwire/chat-core";
