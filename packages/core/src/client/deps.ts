import { v4 as uuidv4 } from "uuid";

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface Timers {
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle | undefined): void;
}

/** Everything the client reads from its environment; tests substitute these. */
export interface ClientDeps {
  timers: Timers;
  now(): number;
  uuid(): string;
  fetch: typeof fetch;
  /** Receives subscriber exceptions, so one failing subscriber cannot stop delivery. */
  reportError(error: unknown): void;
}

// Each default looks the global up per call, so fakes installed after
// construction (fake timers, a stubbed fetch) still apply.
export const globalTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

/** Rethrows outside the current call stack, like an uncaught listener error. */
export function rethrowAsync(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

export function resolveClientDeps(deps: Partial<ClientDeps> = {}): ClientDeps {
  return {
    timers: deps.timers ?? globalTimers,
    now: deps.now ?? (() => Date.now()),
    uuid: deps.uuid ?? (() => uuidv4()),
    fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
    reportError: deps.reportError ?? rethrowAsync,
  };
}
