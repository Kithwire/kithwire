import type { ChatClient } from "../client/types";
import { toError } from "../collection/channel-state";
import type { Unsubscribe } from "../types/common";

/** Last-read message id per user. */
export type ReadPointers = ReadonlyMap<string, number>;

export interface ReadReceiptsListener {
  /**
   * The pointers now: after every successful load of the stored receipts
   * (even one that moved nothing, so a previous error can clear), and a new
   * map whenever one moved.
   */
  onReceipts(receipts: ReadPointers): void;
  /** The stored receipts could not be loaded; live updates still apply. */
  onError(error: Error): void;
}

/** Raises each user's pointer; pointers never move backwards. */
export function raiseReadPointers(
  pointers: ReadPointers,
  reads: Iterable<{ userId: string; lastReadMsgId: number }>,
): ReadPointers {
  let next: Map<string, number> | undefined;
  for (const { userId, lastReadMsgId } of reads) {
    if (lastReadMsgId <= ((next ?? pointers).get(userId) ?? 0)) continue;
    next ??= new Map(pointers);
    next.set(userId, lastReadMsgId);
  }
  return next ?? pointers;
}

/**
 * The read receipts of `channelId`: the stored ones, raised by live
 * `read.updated` events. Reads made while the connection was away are
 * announced to nobody, so the stored receipts are loaded again each time the
 * connection returns, which also retries a load that failed. Returns the
 * function that stops tracking.
 */
export function trackReadReceipts(
  client: Pick<
    ChatClient,
    | "getReadReceipts"
    | "onReadUpdate"
    | "onConnectionStateChange"
    | "connectionState"
  >,
  channelId: string,
  listener: ReadReceiptsListener,
): Unsubscribe {
  let active = true;
  let pointers: ReadPointers = new Map();
  let away = client.connectionState !== "connected";
  const apply = (
    reads: Iterable<{ userId: string; lastReadMsgId: number }>,
    loaded = false,
  ) => {
    const next = raiseReadPointers(pointers, reads);
    if (next === pointers && !loaded) return;
    pointers = next;
    listener.onReceipts(next);
  };
  const load = () =>
    client.getReadReceipts(channelId).then(
      (rows) => {
        if (active) apply(rows, true);
      },
      (cause: unknown) => {
        if (active) listener.onError(toError(cause));
      },
    );
  const stopReads = client.onReadUpdate((id, userId, lastReadMsgId) => {
    if (active && id === channelId) apply([{ userId, lastReadMsgId }]);
  });
  const stopState = client.onConnectionStateChange((state) => {
    if (!active) return;
    if (state !== "connected") {
      away = true;
      return;
    }
    if (!away) return;
    away = false;
    void load();
  });
  void load();
  return () => {
    active = false;
    stopReads();
    stopState();
  };
}
