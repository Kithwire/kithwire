import { DEFAULT_STREAM_IDLE_MS } from "../protocol/limits";

export interface CacheOptions {
  maxMessagesPerChannel?: number;
  maxChannels?: number;
  staleThresholdMs?: number;
}
export interface ChatClientOptions {
  timeouts?: { connectMs?: number; sendMs?: number; streamIdleMs?: number };
  cache?: CacheOptions;
  /**
   * The Kithwire Application this client signs in to. It is part of the name
   * under which unanswered sends are stored, next to the gateway URL and the
   * user; set it when clients of two Applications on one gateway share a
   * storage adapter (or a browser origin) and may sign in the same user id.
   */
  applicationId?: string;
}
export const DEFAULT_CLIENT_OPTIONS = {
  timeouts: {
    connectMs: 10_000,
    sendMs: 5_000,
    streamIdleMs: DEFAULT_STREAM_IDLE_MS,
  },
  cache: {
    maxMessagesPerChannel: 200,
    maxChannels: 100,
    staleThresholdMs: 24 * 60 * 60 * 1000,
  },
};
export function resolveClientOptions(options: ChatClientOptions = {}) {
  const resolved = {
    timeouts: { ...DEFAULT_CLIENT_OPTIONS.timeouts, ...options.timeouts },
    cache: { ...DEFAULT_CLIENT_OPTIONS.cache, ...options.cache },
  };
  for (const [section, values] of Object.entries(resolved)) {
    for (const [name, value] of Object.entries(values)) {
      if (!Number.isSafeInteger(value) || value <= 0)
        throw new Error(`${section}.${name} must be a positive integer`);
    }
  }
  return resolved;
}
