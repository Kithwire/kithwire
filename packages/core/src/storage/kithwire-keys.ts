import { canonicalGatewayUrl } from "../client/gateway-url";
import type { CacheStorage } from "./types";

const KITHWIRE_KEY_PREFIX = "kithwire_";
const QUEUE_KEY_PREFIX = "kithwire_queue_";

/** Whose data a storage entry is: one user of one Application on one gateway. */
export interface StorageIdentity {
  gatewayUrl: string;
  applicationId?: string;
  userId: string;
}

/**
 * The name of an identity in storage that other clients may share. JSON keeps
 * the parts apart whatever characters they contain, and no scope is the
 * beginning of another. The gateway is named by its canonical root, so every
 * spelling `createKithwireClient` accepts for one gateway names the same scope.
 */
export function storageScope(identity: StorageIdentity): string {
  return JSON.stringify([
    canonicalGatewayUrl(identity.gatewayUrl),
    identity.applicationId ?? null,
    identity.userId,
  ]);
}

/** What every key of `scope`'s queued sends begins with. */
export function queueKeyPrefix(scope: string): string {
  return `${QUEUE_KEY_PREFIX}${scope}:`;
}

/** Whether `key` holds a queued send of some identity. */
export function isQueueEntryKey(key: string): boolean {
  return key.startsWith(`${QUEUE_KEY_PREFIX}[`);
}

/**
 * Removes what Kithwire persisted that belongs to no identity: the session
 * record and cached messages. Queued sends stay; each is its sender's.
 */
export function clearKithwireStorage(storage: CacheStorage): void {
  for (const key of storage.getAllKeys())
    if (key.startsWith(KITHWIRE_KEY_PREFIX) && !isQueueEntryKey(key))
      storage.removeItem(key);
}

/**
 * Removes every unanswered send stored for `identity`, whichever client made
 * it: the ones a client would otherwise send when that identity connects
 * next. For a host's logout; Kithwire itself never calls it, because another
 * client of the same identity (a second tab) may still be waiting to send
 * them. Call it after `disconnect()`.
 */
export function clearStoredSends(
  storage: CacheStorage,
  identity: StorageIdentity,
): void {
  const scope = storageScope(identity);
  for (const key of storage.getAllKeys())
    if (isQueueEntryKey(key) && queueScopeOf(key) === scope)
      storage.removeItem(key);
}

/**
 * The scope a queue entry's key names, in its canonical form: a key written
 * while scopes named the gateway as it was spelt (before release) names the
 * same scope as one written since. Undefined for a key that names none.
 */
function queueScopeOf(key: string): string | undefined {
  const rest = key.slice(QUEUE_KEY_PREFIX.length);
  // An id may itself hold "]:", so each candidate end is tried in turn.
  for (
    let end = rest.indexOf("]:");
    end >= 0;
    end = rest.indexOf("]:", end + 1)
  ) {
    const scope = scopeFrom(rest.slice(0, end + 1));
    if (scope !== undefined) return scope;
  }
  return undefined;
}

/** The canonical scope a stored `[gateway, application, user]` names. */
function scopeFrom(text: string): string | undefined {
  let parts: unknown;
  try {
    parts = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parts) || parts.length !== 3) return undefined;
  const [gatewayUrl, applicationId, userId] = parts;
  if (typeof gatewayUrl !== "string" || typeof userId !== "string")
    return undefined;
  if (applicationId !== null && typeof applicationId !== "string")
    return undefined;
  return storageScope({
    gatewayUrl,
    applicationId: applicationId ?? undefined,
    userId,
  });
}
