import type { CardActionEvent } from "../types/card";
import type { MessageUpdate, MessagesRefresh } from "../types/message";

interface Versioned<T> {
  version: number;
  value: T;
}

/**
 * Live changes to one channel, each stamped with a monotonically increasing
 * version. A history page fetched while changes keep arriving is older than
 * the changes recorded after its request started; `overlay` re-applies them
 * so `reconcileRecoveryMessages` never rolls them back.
 */
export interface LiveMutationLog {
  /** The version of the latest recorded change; capture it when a request starts. */
  readonly version: number;
  /** A message arrived or an own send was acknowledged. */
  recordArrival(id: number): void;
  recordUpdate(update: MessageUpdate): void;
  recordDelete(id: number): void;
  recordCardAction(event: CardActionEvent): void;
  /** Ids of messages changed after `since`. */
  changedSince(since: number): number[];
  /** `refresh` plus the deletes, edits and card answers recorded after `since` for its protected ids. */
  overlay(refresh: MessagesRefresh, since: number): MessagesRefresh;
}

export function createLiveMutationLog(): LiveMutationLog {
  let version = 0;
  const changed = new Map<number, number>();
  const updates = new Map<number, Versioned<MessageUpdate>>();
  const deletes = new Map<number, number>();
  const cardActions: Versioned<CardActionEvent>[] = [];
  const touch = (id: number) => {
    version += 1;
    changed.set(id, version);
    return version;
  };
  return {
    get version() {
      return version;
    },
    recordArrival: (id) => {
      touch(id);
    },
    recordUpdate: (update) => {
      updates.set(update.id, { version: touch(update.id), value: update });
    },
    recordDelete: (id) => {
      deletes.set(id, touch(id));
    },
    recordCardAction: (event) => {
      cardActions.push({ version: touch(event.messageId), value: event });
    },
    changedSince: (since) =>
      [...changed].filter(([, at]) => at > since).map(([id]) => id),
    overlay: (refresh, since) => {
      const isProtected = new Set(refresh.protectedIds);
      const recent = (id: number, at: number) =>
        isProtected.has(id) && at > since;
      return {
        ...refresh,
        deletedIds: [
          ...refresh.deletedIds,
          ...[...deletes]
            .filter(([id, at]) => recent(id, at))
            .map(([id]) => id),
        ],
        updates: [
          ...refresh.updates,
          ...[...updates.values()]
            .filter(({ version: at, value }) => recent(value.id, at))
            .map(({ value }) => value),
        ],
        cardActions: [
          ...refresh.cardActions,
          ...cardActions
            .filter(({ version: at, value }) => recent(value.messageId, at))
            .map(({ value }) => value),
        ],
      };
    },
  };
}
