import type { ConnectionState } from "../transport/types";

/**
 * Reports each completed reconnect. Durable changes made while this client
 * was offline (Card Actions, edits) never arrive as events, so the latest
 * page is fetched again after one.
 */
export interface ReconnectTracker {
  /** True exactly once per disconnect → connected cycle. */
  next(state: ConnectionState): boolean;
}

export function createReconnectTracker(): ReconnectTracker {
  let wasDisconnected = false;
  return {
    next(state: ConnectionState): boolean {
      if (state !== "connected") {
        wasDisconnected = true;
        return false;
      }
      if (!wasDisconnected) return false;
      wasDisconnected = false;
      return true;
    },
  };
}
