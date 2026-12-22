import { describe, expect, it } from "vitest";
import {
  LocalStorageCacheAdapter,
  type StorageFailure,
} from "../cache/LocalStorageCacheAdapter";

/** A Storage that fills up after `capacity` entries, like a browser over quota. */
function boundedStorage(capacity: number): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      if (!values.has(key) && values.size >= capacity)
        throw new DOMException("quota", "QuotaExceededError");
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
}

describe("LocalStorageCacheAdapter", () => {
  it("stores and lists values", () => {
    const storage = boundedStorage(10);
    const adapter = new LocalStorageCacheAdapter({ storage: () => storage });
    adapter.setItem("a", "1");
    adapter.setItem("b", "2");
    adapter.removeItem("a");
    expect(adapter.getItem("b")).toBe("2");
    expect(adapter.getAllKeys()).toEqual(["b"]);
    expect(adapter.getItem("missing")).toBeNull();
  });

  it("reports a write over quota without throwing", () => {
    const full = boundedStorage(1);
    const failures: StorageFailure[] = [];
    const adapter = new LocalStorageCacheAdapter({
      storage: () => full,
      onError: (failure) => failures.push(failure),
    });
    adapter.setItem("a", "1");
    expect(() => adapter.setItem("b", "2")).not.toThrow();
    expect(failures.map((f) => [f.operation, f.key])).toEqual([
      ["setItem", "b"],
    ]);
    expect(adapter.getItem("a")).toBe("1");
  });

  it("acts as an empty cache when storage is unavailable, and says so", () => {
    const failures: StorageFailure[] = [];
    const adapter = new LocalStorageCacheAdapter({
      storage: () => {
        throw new DOMException("denied", "SecurityError");
      },
      onError: (failure) => failures.push(failure),
    });
    expect(adapter.getItem("k")).toBeNull();
    expect(adapter.getAllKeys()).toEqual([]);
    adapter.setItem("k", "v");
    adapter.removeItem("k");
    expect(failures.map((f) => f.operation)).toEqual([
      "getItem",
      "getAllKeys",
      "setItem",
      "removeItem",
    ]);
  });
});
