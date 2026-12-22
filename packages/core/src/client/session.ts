import type { ServerFrame } from "../protocol/frames";
import type { CacheStorage } from "../storage/types";
import type { Unsubscribe } from "../types/common";
import { AuthError } from "./auth-error";
import type { Timers } from "./deps";
import { TimeoutError } from "./errors";

const SESSION_META_KEY = "kithwire_meta";

/**
 * Who last synced through this storage, and when: the owner of everything in
 * it that carries no identity of its own (cached messages).
 */
export interface SessionMeta {
  lastSyncTimestamp: number;
  /** The identity's `storageScope`. */
  scope: string;
}

/**
 * The gateway's WebSocket endpoint for its REST base URL: the same base, so
 * a base that is wrong for REST never connects a socket either.
 */
export function websocketUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}/ws`;
}

/**
 * Whether what Kithwire persisted without an identity may be used by `scope`:
 * "absent" when no session was recorded, "discard" when it belongs to another
 * identity, is older than `staleAfterMs` or cannot be read.
 */
export function classifyStoredSession(
  storage: CacheStorage,
  scope: string,
  now: number,
  staleAfterMs: number,
): "absent" | "reusable" | "discard" {
  const raw = storage.getItem(SESSION_META_KEY);
  if (raw === null) return "absent";
  const meta = decodeSessionMeta(raw);
  if (!meta || meta.scope !== scope) return "discard";
  return now - meta.lastSyncTimestamp > staleAfterMs ? "discard" : "reusable";
}

function decodeSessionMeta(raw: string): SessionMeta | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { lastSyncTimestamp, scope } = value as Record<string, unknown>;
  // A timestamp no clock reaches (or no integer) would keep the cache forever.
  if (!Number.isSafeInteger(lastSyncTimestamp) || typeof scope !== "string")
    return undefined;
  return { lastSyncTimestamp: lastSyncTimestamp as number, scope };
}

export function writeSessionMeta(
  storage: CacheStorage,
  meta: SessionMeta,
): void {
  storage.setItem(SESSION_META_KEY, JSON.stringify(meta));
}

/**
 * Asks the provider for a token. Returns nothing when the attempt was
 * superseded meanwhile; a typed denial is terminal (docs/protocol.md) and is
 * reported through `onDenied` before it is rethrown.
 */
export async function obtainToken(
  provider: () => Promise<string>,
  isCurrent: () => boolean,
  onDenied: (error: AuthError) => void,
): Promise<string | undefined> {
  try {
    return await provider();
  } catch (error) {
    if (!isCurrent()) return undefined;
    if (error instanceof AuthError) onDenied(error);
    throw error;
  }
}

export interface EstablishedWait {
  onFrame(handler: (frame: ServerFrame) => void): Unsubscribe;
  onAuthError(handler: (error: AuthError) => void): Unsubscribe;
  timers: Timers;
  timeoutMs: number;
}

/** A wait for connection.established that whoever started it can call off. */
export interface PendingHandshake {
  established: Promise<void>;
  /** Rejects `established` with `error`, unless it has settled. */
  cancel(error: Error): void;
}

/**
 * `established` resolves on connection.established and rejects on an auth
 * error, the timeout or `cancel`. The frame names no connection attempt, so
 * the caller cancels the wait once its attempt is no longer the current one.
 */
export function awaitEstablished({
  onFrame,
  onAuthError,
  timers,
  timeoutMs,
}: EstablishedWait): PendingHandshake {
  let cancel!: (error: Error) => void;
  const established = new Promise<void>((resolve, reject) => {
    let waiting = true;
    /** Ends the wait once; false when it had ended. */
    const stop = () => {
      if (!waiting) return false;
      waiting = false;
      timers.clearTimeout(timer);
      stopFrames();
      stopAuthErrors();
      return true;
    };
    cancel = (error) => {
      if (stop()) reject(error);
    };
    const stopAuthErrors = onAuthError(cancel);
    const stopFrames = onFrame((frame) => {
      if (frame.type === "connection.established" && stop()) resolve();
    });
    const timer = timers.setTimeout(
      () => cancel(new TimeoutError("connect", "Connection timeout")),
      timeoutMs,
    );
  });
  return { established, cancel };
}
