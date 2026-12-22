import type { Unsubscribe } from "../types/common";

/**
 * An observable value that is live only while observed: the first subscriber
 * runs `activate`, the last one leaving runs what it returned. Shaped for
 * React's `useSyncExternalStore` (stable `subscribe`, cached snapshot).
 */
export interface ActiveStore<T> {
  get(): T;
  set(next: T): void;
  subscribe(listener: () => void): Unsubscribe;
  close(): void;
}

export function createActiveStore<T>(
  initial: T,
  activate: () => Unsubscribe,
): ActiveStore<T> {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  let deactivate: Unsubscribe | undefined;
  const stop = () => {
    deactivate?.();
    deactivate = undefined;
  };
  return {
    get: () => snapshot,
    set: (next) => {
      if (Object.is(next, snapshot)) return;
      snapshot = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) deactivate = activate();
      return () => {
        if (listeners.delete(listener) && listeners.size === 0) stop();
      };
    },
    close: () => {
      listeners.clear();
      stop();
    },
  };
}
