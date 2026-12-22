import type { IdentityReset } from "../client/chat-events";
import type { ChatClient } from "../client/types";
import type { Unsubscribe } from "../types/common";

/** The part of a client that says whose data a controller holds. */
export type IdentitySource = Pick<
  ChatClient,
  "identityEpoch" | "connectionState" | "onIdentityReset"
>;

export interface IdentityWatch {
  /**
   * Reports an end of the signed-in identity nobody has reported yet, before
   * it returns. For every read and command of a controller that may not have
   * been watching when the identity ended.
   */
  reconcile(): void;
  /** Reports each end of the signed-in identity until the result is called. */
  watch(): Unsubscribe;
}

/**
 * Lets a controller that is live only while observed drop what it loaded for
 * an identity that has ended since, however long it went unobserved, and
 * before anyone reads it. Each ended identity is reported to `onReset` once.
 */
export function createIdentityWatch(
  client: IdentitySource,
  onReset: (reason: IdentityReset) => void,
): IdentityWatch {
  // A client written before identities were counted reports every event.
  const counted = () => client.identityEpoch !== undefined;
  const epoch = () => client.identityEpoch ?? 0;
  let seen = epoch();
  const report = (reason: IdentityReset) => {
    seen = epoch();
    onReset(reason);
  };
  const reconcile = () => {
    if (epoch() === seen) return;
    // What ended is unknown; what matters is whether anything can be loaded.
    report(
      client.connectionState === "unauthorized" ? "unauthorized" : "switched",
    );
  };
  return {
    reconcile,
    watch() {
      reconcile();
      const stop = client.onIdentityReset?.((reason) => {
        if (!counted() || epoch() !== seen) report(reason);
      });
      return () => stop?.();
    },
  };
}
