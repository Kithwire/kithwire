import type { CacheStorage } from "../../storage/types";

export function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: CacheStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    getAllKeys: () => [...values.keys()],
  };
  return { storage, values };
}
