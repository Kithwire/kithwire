import { isVisibleTo } from "../cards/visibility";
import { AuthError } from "../client/auth-error";
import {
  RequestCancelledError,
  RequestSupersededError,
} from "../client/errors";
import { HttpResponseError } from "../client/http";
import type { ChatClient } from "../client/types";
import { toError } from "../collection/channel-state";
import type {
  ChannelSummary,
  ListChannelsParams,
  UnreadSummary,
  UnreadSummaryParams,
} from "../types/channel";
import type { Unsubscribe } from "../types/common";
import {
  type ChannelListAction,
  channelListReducer,
} from "./channel-list-reducer";

export interface ChannelListSnapshot {
  readonly channels: ReadonlyArray<ChannelSummary>;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly hasMore: boolean;
  readonly error: Error | null;
}

export interface ChannelListControllerOptions {
  status?: ListChannelsParams["status"];
  type?: string;
  limit?: number;
  /** Coalescing delay (ms) for background refreshes triggered by live events. */
  refreshDebounceMs?: number;
}

export interface ChannelListController {
  getSnapshot(): ChannelListSnapshot;
  subscribe(listener: () => void): Unsubscribe;
  /** Reloads the first page of channels (`hasMore` stays true for older pages). */
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  /** Retries whichever operation (`loadMore` or `refresh`) most recently failed. */
  retry(): Promise<void>;
  destroy(): void;
}

const DEFAULT_REFRESH_DEBOUNCE_MS = 150;
const MAX_TRACKED_MSG_IDS = 200;
const MAX_IN_FLIGHT_TRACKED_MSG_IDS = 5000;
const MAX_REFRESH_PAGES = 5;

// Coordinates permanent discovery refusals (HTTP 401/403 or AuthError on
// /channels or /channels/unread) across all active list and unread controllers
// attached to the same ChatClient for the same identityEpoch.
type DiscoveryRefusalListener = (error: Error, epoch: number) => void;
const discoveryRefusalBus = new WeakMap<
  ChatClient,
  Set<DiscoveryRefusalListener>
>();

function subscribeDiscoveryRefusal(
  client: ChatClient,
  listener: DiscoveryRefusalListener,
): Unsubscribe {
  let set = discoveryRefusalBus.get(client);
  if (!set) {
    set = new Set();
    discoveryRefusalBus.set(client, set);
  }
  set.add(listener);
  return () => {
    const current = discoveryRefusalBus.get(client);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) discoveryRefusalBus.delete(client);
  };
}

function broadcastDiscoveryRefusal(
  client: ChatClient,
  error: Error,
  epoch: number,
): void {
  const set = discoveryRefusalBus.get(client);
  if (!set) return;
  for (const listener of [...set]) {
    listener(error, epoch);
  }
}

function isCancellation(error: unknown): boolean {
  return (
    error instanceof RequestCancelledError ||
    error instanceof RequestSupersededError
  );
}

function isPermanentDiscoveryRefusal(error: unknown): boolean {
  return (
    error instanceof AuthError ||
    (error instanceof HttpResponseError &&
      (error.status === 401 || error.status === 403))
  );
}

/** Bounded insertion-order set; returns the evicted ID when capacity is exceeded. */
function rememberBounded(
  set: Set<number>,
  id: number,
  maxSize = MAX_TRACKED_MSG_IDS,
): number | undefined {
  if (set.has(id)) return undefined;
  set.add(id);
  if (set.size > maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
    return oldest;
  }
  return undefined;
}

function trimBoundedSet(set: Set<number>, maxSize: number): void {
  while (set.size > maxSize) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/** Preserves monotonic `lastReadMsgId` from existing rows when replacing with a server window. */
function preserveMonotonicReads(
  previous: ReadonlyArray<ChannelSummary>,
  incoming: ReadonlyArray<ChannelSummary>,
): ChannelSummary[] {
  const prevReadById = new Map<string, number>();
  for (const ch of previous) {
    if (ch.lastReadMsgId !== undefined) {
      prevReadById.set(ch.id, ch.lastReadMsgId);
    }
  }
  if (prevReadById.size === 0) return [...incoming];
  return incoming.map((ch) => {
    const prevRead = prevReadById.get(ch.id);
    if (
      prevRead === undefined ||
      (ch.lastReadMsgId !== undefined && ch.lastReadMsgId >= prevRead)
    ) {
      return ch;
    }
    const caughtUp =
      ch.lastMessage === undefined || prevRead >= ch.lastMessage.id;
    return {
      ...ch,
      lastReadMsgId: prevRead,
      unreadCount: caughtUp ? 0 : ch.unreadCount,
      unreadCountCapped: caughtUp ? false : ch.unreadCountCapped,
    };
  });
}

/**
 * Live inbox state controller shared by `@kithwire/chat-react` and
 * `@kithwire/chat-react-native`. Serializes full-window refresh against
 * pagination via request epochs, fences revocations and deletion tombstones,
 * replays non-overlapping live events, reconciles on connect/reconnect, and
 * invalidates all in-flight requests on permanent refusal or identity switch.
 */
export function createChannelListController(
  client: ChatClient,
  options: ChannelListControllerOptions = {},
): ChannelListController {
  const {
    status,
    type,
    limit,
    refreshDebounceMs = DEFAULT_REFRESH_DEBOUNCE_MS,
  } = options;

  let snapshot: ChannelListSnapshot = {
    channels: [],
    loading: true,
    loadingMore: false,
    hasMore: false,
    error: null,
  };
  let nextCursor: string | null = null;
  let pagesLoaded = 1;
  let identityVersion = 0;
  let paginationEpoch = 0;
  let nextFlightToken = 0;
  let destroyed = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let lastErrorFromLoadMore = false;

  // Request-owned single-flight refresh state + trailing dirty flag.
  let activeRefreshToken: number | null = null;
  let refreshDirty = false;
  let refreshDirtyResetWindow = false;
  let refreshReplay: ChannelListAction[] = [];

  // Request-owned pagination flight (invalidated whenever refresh or refusal runs).
  let activeLoadMoreToken: number | null = null;

  // Revocation tombstones: channelId -> mutation sequence when revoked.
  let mutationSeq = 0;
  const revokedAt = new Map<string, number>();

  // Per-channel message id dedup, server high-water boundary & deletion tombstones.
  const seenMsgIds = new Map<string, Set<number>>();
  const seenEvictedMaxId = new Map<string, number>();
  const deletedMsgIds = new Map<string, Set<number>>();
  const reconciledDeletedMsgIds = new Map<string, Set<number>>();
  const reconciledOlderMsgIds = new Map<string, Set<number>>();
  const reconciledReadIds = new Map<string, Set<number>>();
  const knownReadByChannel = new Map<string, number>();
  const serverHighWaterMsgId = new Map<string, number>();
  let deletedOverflowSeq = 0;

  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const setSnapshot = (patch: Partial<ChannelListSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    notify();
  };

  const getSet = (map: Map<string, Set<number>>, channelId: string) => {
    let set = map.get(channelId);
    if (!set) {
      set = new Set();
      map.set(channelId, set);
    }
    return set;
  };

  const dispatch = (action: ChannelListAction) => {
    if (activeRefreshToken !== null) refreshReplay.push(action);
    const nextChannels = channelListReducer(snapshot.channels, action);
    if (nextChannels !== snapshot.channels) {
      setSnapshot({ channels: nextChannels });
    }
  };

  const markRevoked = (channelId: string) => {
    revokedAt.set(channelId, ++mutationSeq);
    dispatch({ type: "remove", channelId });
  };

  const filterUnrevoked = (
    items: ReadonlyArray<ChannelSummary>,
    startedSeq: number,
  ): ChannelSummary[] =>
    items.filter((ch) => {
      const revokedSeq = revokedAt.get(ch.id);
      return revokedSeq === undefined || revokedSeq <= startedSeq;
    });

  /**
   * Scrubs any REST preview whose message ID already has a local deletion
   * tombstone, and schedules reconciliation when an unread non-last message on
   * the incoming page was deleted before the page committed.
   */
  const applyDeletionTombstones = (
    items: ReadonlyArray<ChannelSummary>,
  ): { channels: ChannelSummary[]; needsFollowUp: boolean } => {
    let needsFollowUp = false;
    const channels = items.map((ch) => {
      const deleted = deletedMsgIds.get(ch.id);
      if (!deleted || deleted.size === 0) return ch;
      let result = ch;
      const msg = ch.lastMessage;
      if (msg && !msg.isDeleted && deleted.has(msg.id)) {
        const alreadyReconciled = reconciledDeletedMsgIds.get(ch.id);
        if (!alreadyReconciled?.has(msg.id)) {
          rememberBounded(getSet(reconciledDeletedMsgIds, ch.id), msg.id);
          needsFollowUp = true;
        }
        result = {
          ...ch,
          lastMessage: { ...msg, isDeleted: true, content: "" },
        };
      }
      if (result.unreadCount > 0) {
        const readBound = result.lastReadMsgId ?? 0;
        const upperBound = result.lastMessage?.id;
        for (const delId of deleted) {
          if (
            delId > readBound &&
            (upperBound === undefined || delId <= upperBound)
          ) {
            const alreadyReconciled = reconciledDeletedMsgIds.get(ch.id);
            if (!alreadyReconciled?.has(delId)) {
              rememberBounded(getSet(reconciledDeletedMsgIds, ch.id), delId);
              needsFollowUp = true;
            }
          }
        }
      }
      return result;
    });
    return { channels, needsFollowUp };
  };

  /**
   * Applies locally observed read receipts (including those that arrived while
   * initial load or pagination was in flight) to an incoming REST page, and
   * signals reconciliation when a partial read makes the unread count stale.
   */
  const applyKnownReads = (
    items: ReadonlyArray<ChannelSummary>,
  ): { channels: ChannelSummary[]; needsFollowUp: boolean } => {
    let needsFollowUp = false;
    const channels = items.map((ch) => {
      const serverRead = ch.lastReadMsgId;
      const prevKnown = knownReadByChannel.get(ch.id);
      if (
        serverRead !== undefined &&
        (prevKnown === undefined || serverRead > prevKnown)
      ) {
        knownReadByChannel.set(ch.id, serverRead);
      }
      if (
        prevKnown === undefined ||
        (serverRead !== undefined && serverRead >= prevKnown)
      ) {
        return ch;
      }
      const caughtUp =
        ch.lastMessage === undefined || prevKnown >= ch.lastMessage.id;
      if (!caughtUp && ch.unreadCount > 0) {
        const reconciled = getSet(reconciledReadIds, ch.id);
        if (!reconciled.has(prevKnown)) {
          rememberBounded(reconciled, prevKnown);
          needsFollowUp = true;
        }
      }
      return {
        ...ch,
        lastReadMsgId: prevKnown,
        unreadCount: caughtUp ? 0 : ch.unreadCount,
        unreadCountCapped: caughtUp ? false : ch.unreadCountCapped,
      };
    });
    return { channels, needsFollowUp };
  };

  const recordServerHighWater = (items: ReadonlyArray<ChannelSummary>) => {
    for (const ch of items) {
      if (ch.lastMessage) {
        const prev = serverHighWaterMsgId.get(ch.id) ?? 0;
        if (ch.lastMessage.id > prev) {
          serverHighWaterMsgId.set(ch.id, ch.lastMessage.id);
        }
      }
    }
  };

  const pruneDeletionTombstonesIfIdle = () => {
    if (activeRefreshToken !== null || activeLoadMoreToken !== null) return;
    for (const set of deletedMsgIds.values()) {
      trimBoundedSet(set, MAX_TRACKED_MSG_IDS);
    }
  };

  const recordDeletionTombstone = (channelId: string, messageId: number) => {
    const inFlight =
      activeRefreshToken !== null || activeLoadMoreToken !== null;
    const cap = inFlight ? MAX_IN_FLIGHT_TRACKED_MSG_IDS : MAX_TRACKED_MSG_IDS;
    const evicted = rememberBounded(
      getSet(deletedMsgIds, channelId),
      messageId,
      cap,
    );
    if (evicted !== undefined && inFlight) {
      deletedOverflowSeq = ++mutationSeq;
    }
  };

  const applyReplayWithoutDoubleCount = (
    base: ReadonlyArray<ChannelSummary>,
    actions: ReadonlyArray<ChannelListAction>,
  ): { channels: ChannelSummary[]; ambiguous: boolean } => {
    // Compare each replayed event against the immutable REST snapshot boundary
    // so earlier replayed messages never mask later out-of-order arrivals.
    const baseById = new Map<string, ChannelSummary>();
    for (const ch of base) baseById.set(ch.id, ch);

    let current = [...base];
    let ambiguous = false;
    for (const action of actions) {
      if (action.type === "message_new") {
        const serverCh = baseById.get(action.message.channelId);
        if (serverCh?.lastMessage) {
          if (serverCh.lastMessage.id >= action.message.id) {
            // Authoritative REST snapshot already saw this id or a newer one;
            // skip local increment to avoid double-counting. Reconcile once if
            // an older unread-eligible message could have committed late.
            if (
              action.message.id < serverCh.lastMessage.id &&
              action.message.senderId !== action.currentUserId &&
              action.message.type !== "system" &&
              (serverCh.lastReadMsgId === undefined ||
                action.message.id > serverCh.lastReadMsgId)
            ) {
              const reconciled = getSet(
                reconciledOlderMsgIds,
                action.message.channelId,
              );
              if (!reconciled.has(action.message.id)) {
                rememberBounded(reconciled, action.message.id);
                ambiguous = true;
              }
            }
            continue;
          }
        }
      }
      current = channelListReducer(current, action);
    }
    return { channels: current, ambiguous };
  };

  const clearTimer = () => {
    if (refreshTimer !== undefined) {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
  };

  const handlePermanentRefusal = (error: unknown) => {
    clearTimer();
    ++identityVersion;
    ++paginationEpoch;
    activeRefreshToken = null;
    activeLoadMoreToken = null;
    refreshDirty = false;
    refreshDirtyResetWindow = false;
    refreshReplay = [];
    lastErrorFromLoadMore = false;
    nextCursor = null;
    pagesLoaded = 1;
    knownReadByChannel.clear();
    reconciledReadIds.clear();
    seenEvictedMaxId.clear();
    serverHighWaterMsgId.clear();
    reconciledOlderMsgIds.clear();
    pruneDeletionTombstonesIfIdle();
    setSnapshot({
      channels: [],
      loading: false,
      loadingMore: false,
      hasMore: false,
      error: toError(error),
    });
  };

  const runRefresh = async (
    silent: boolean,
    resetWindow: boolean,
  ): Promise<void> => {
    if (destroyed) return;
    if (activeRefreshToken !== null) {
      refreshDirty = true;
      if (resetWindow) refreshDirtyResetWindow = true;
      return;
    }

    // Starting a refresh invalidates any in-flight pagination request so old
    // pages can never race cursor ownership or bypass cleared tombstones.
    ++paginationEpoch;
    activeLoadMoreToken = null;

    const myToken = ++nextFlightToken;
    activeRefreshToken = myToken;
    refreshReplay = [];
    const preRefreshById = new Map<string, ChannelSummary>();
    for (const ch of snapshot.channels) preRefreshById.set(ch.id, ch);
    const ver = identityVersion;
    const pagEpoch = paginationEpoch;
    const epoch = client.identityEpoch;
    const startedSeq = mutationSeq;
    const targetPages = resetWindow
      ? 1
      : Math.max(1, Math.min(pagesLoaded, MAX_REFRESH_PAGES));

    if (!silent) {
      lastErrorFromLoadMore = false;
      setSnapshot({ loading: true, loadingMore: false, error: null });
    } else if (snapshot.loadingMore) {
      setSnapshot({ loadingMore: false });
    }

    const isStillCurrent = () =>
      !destroyed &&
      activeRefreshToken === myToken &&
      ver === identityVersion &&
      pagEpoch === paginationEpoch &&
      epoch === client.identityEpoch;

    try {
      const collected: ChannelSummary[] = [];
      let cursor: string | null = null;
      let fetchedPages = 0;

      for (let i = 0; i < targetPages; i++) {
        const page = await client.listChannels({
          status,
          type,
          limit,
          ...(cursor ? { cursor } : {}),
        });
        if (!isStillCurrent()) return;
        collected.push(...page.channels);
        cursor = page.nextCursor;
        fetchedPages += 1;
        if (cursor === null) break;
      }

      if (deletedOverflowSeq > startedSeq) {
        // Tombstone set overflowed during this flight; re-fetch cleanly instead
        // of trusting potentially stale previews.
        refreshDirty = true;
        if (resetWindow) refreshDirtyResetWindow = true;
        return;
      }

      // Safe to prune tombstones predating startedSeq: no older loadMore can commit.
      for (const [id, seq] of revokedAt) {
        if (seq <= startedSeq) revokedAt.delete(id);
      }

      const unrevoked = filterUnrevoked(collected, startedSeq);
      recordServerHighWater(unrevoked);

      // Rescue any previously loaded, unrevoked channel that moved across
      // independent page snapshots during a refresh because of a live event.
      const collectedIds = new Set(unrevoked.map((c) => c.id));
      let movedAcrossBoundary = false;
      for (const action of refreshReplay) {
        let affectedId: string | undefined;
        if (action.type === "message_new") {
          affectedId = action.message.channelId;
        } else if (
          action.type === "message_updated" ||
          action.type === "participant_joined" ||
          action.type === "participant_updated"
        ) {
          affectedId = action.channelId;
        }
        if (!affectedId || collectedIds.has(affectedId)) continue;
        const revokedSeq = revokedAt.get(affectedId);
        if (revokedSeq !== undefined && revokedSeq > startedSeq) continue;
        const prior = preRefreshById.get(affectedId);
        if (prior) {
          unrevoked.push(prior);
          collectedIds.add(affectedId);
          movedAcrossBoundary = true;
        }
      }

      const { channels: withKnownReads, needsFollowUp: readNeedsFollowUp } =
        applyKnownReads(unrevoked);
      const { channels: scrubbed, needsFollowUp: deleteNeedsFollowUp } =
        applyDeletionTombstones(withKnownReads);
      const monotonic = preserveMonotonicReads(snapshot.channels, scrubbed);
      const replaced = channelListReducer([], {
        type: "replace",
        channels: monotonic,
      });
      const { channels: finalChannels, ambiguous } =
        applyReplayWithoutDoubleCount(replaced, refreshReplay);

      nextCursor = cursor;
      pagesLoaded = Math.max(1, fetchedPages);
      if (
        readNeedsFollowUp ||
        deleteNeedsFollowUp ||
        ambiguous ||
        movedAcrossBoundary
      ) {
        refreshDirty = true;
      }

      lastErrorFromLoadMore = false;
      setSnapshot({
        channels: finalChannels,
        loading: false,
        loadingMore: false,
        hasMore: nextCursor !== null,
        error: null,
      });
    } catch (cause) {
      if (
        destroyed ||
        ver !== identityVersion ||
        epoch !== client.identityEpoch
      ) {
        return;
      }
      if (isPermanentDiscoveryRefusal(cause)) {
        broadcastDiscoveryRefusal(client, toError(cause), epoch);
        return;
      }
      if (!isStillCurrent()) return;
      if (isCancellation(cause)) {
        setSnapshot({ loading: false });
        return;
      }
      lastErrorFromLoadMore = false;
      setSnapshot({ loading: false, error: toError(cause) });
    } finally {
      if (activeRefreshToken === myToken) {
        activeRefreshToken = null;
        refreshReplay = [];
        pruneDeletionTombstonesIfIdle();
        if (
          !destroyed &&
          ver === identityVersion &&
          epoch === client.identityEpoch &&
          refreshDirty
        ) {
          const nextReset = refreshDirtyResetWindow;
          refreshDirty = false;
          refreshDirtyResetWindow = false;
          void runRefresh(true, nextReset);
        }
      }
    }
  };

  const scheduleSilentRefresh = (resetWindow = false) => {
    if (destroyed) return;
    if (refreshDebounceMs <= 0) {
      void runRefresh(true, resetWindow);
      return;
    }
    if (resetWindow) refreshDirtyResetWindow = true;
    if (refreshTimer !== undefined) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      const reset = refreshDirtyResetWindow;
      refreshDirtyResetWindow = false;
      void runRefresh(true, reset);
    }, refreshDebounceMs);
  };

  const loadMore = async (): Promise<void> => {
    if (
      destroyed ||
      snapshot.loading ||
      activeRefreshToken !== null ||
      activeLoadMoreToken !== null ||
      !nextCursor
    ) {
      return;
    }
    const myToken = ++nextFlightToken;
    activeLoadMoreToken = myToken;
    const cursor = nextCursor;
    const ver = identityVersion;
    const pagEpoch = paginationEpoch;
    const epoch = client.identityEpoch;
    const startedSeq = mutationSeq;
    lastErrorFromLoadMore = false;
    setSnapshot({ loadingMore: true, error: null });

    const isStillCurrent = () =>
      !destroyed &&
      activeLoadMoreToken === myToken &&
      ver === identityVersion &&
      pagEpoch === paginationEpoch &&
      epoch === client.identityEpoch;

    try {
      const page = await client.listChannels({ status, type, limit, cursor });
      if (!isStillCurrent()) return;
      if (deletedOverflowSeq > startedSeq) {
        setSnapshot({ loadingMore: false });
        scheduleSilentRefresh(false);
        return;
      }

      const unrevoked = filterUnrevoked(page.channels, startedSeq);
      recordServerHighWater(unrevoked);
      const { channels: withKnownReads, needsFollowUp: readNeedsFollowUp } =
        applyKnownReads(unrevoked);
      const { channels: scrubbed, needsFollowUp: deleteNeedsFollowUp } =
        applyDeletionTombstones(withKnownReads);
      nextCursor = page.nextCursor;
      pagesLoaded += 1;
      lastErrorFromLoadMore = false;

      setSnapshot({
        channels: channelListReducer(snapshot.channels, {
          type: "append_page",
          channels: scrubbed,
        }),
        loadingMore: false,
        hasMore: nextCursor !== null,
        error: null,
      });
      if (readNeedsFollowUp || deleteNeedsFollowUp) {
        scheduleSilentRefresh(false);
      }
    } catch (cause) {
      // A same-identity permanent refusal (401/403/AuthError) must still
      // invalidate any overlapping refresh and sibling unread controller even
      // if paginationEpoch was already bumped by a refresh.
      if (
        destroyed ||
        ver !== identityVersion ||
        epoch !== client.identityEpoch
      ) {
        return;
      }
      if (isPermanentDiscoveryRefusal(cause)) {
        broadcastDiscoveryRefusal(client, toError(cause), epoch);
        return;
      }
      if (!isStillCurrent()) return;
      if (isCancellation(cause)) {
        setSnapshot({ loadingMore: false });
        return;
      }
      lastErrorFromLoadMore = true;
      setSnapshot({ loadingMore: false, error: toError(cause) });
    } finally {
      if (activeLoadMoreToken === myToken) {
        activeLoadMoreToken = null;
        pruneDeletionTombstonesIfIdle();
      }
    }
  };

  const unsubs: Unsubscribe[] = [
    subscribeDiscoveryRefusal(client, (error, refusedEpoch) => {
      if (destroyed || refusedEpoch !== client.identityEpoch) return;
      handlePermanentRefusal(error);
    }),
    client.onMessage((message) => {
      if (destroyed || message.id <= 0 || message.isDeleted) return;
      const userId = client.userId ?? "";
      if (!isVisibleTo(message, userId)) return;
      const deleted = deletedMsgIds.get(message.channelId);
      if (deleted?.has(message.id)) return;
      const seen = getSet(seenMsgIds, message.channelId);
      if (seen.has(message.id)) return;
      const evictedId = rememberBounded(seen, message.id);
      if (evictedId !== undefined) {
        const prevEvicted = seenEvictedMaxId.get(message.channelId) ?? 0;
        if (evictedId > prevEvicted) {
          seenEvictedMaxId.set(message.channelId, evictedId);
        }
      }

      const target = snapshot.channels.find((c) => c.id === message.channelId);
      if (target) {
        const highWater = serverHighWaterMsgId.get(message.channelId) ?? 0;
        const evictedMax = seenEvictedMaxId.get(message.channelId) ?? 0;
        if (
          (highWater > 0 && message.id <= highWater) ||
          (evictedMax > 0 && message.id <= evictedMax)
        ) {
          // Delayed/sync message at or below REST high-water or an evicted
          // dedup ID: never increment unread locally (avoids double-counting);
          // reconcile once if an older unread-eligible message is ambiguous.
          if (
            message.id !== highWater &&
            message.senderId !== userId &&
            message.type !== "system" &&
            (target.lastReadMsgId === undefined ||
              message.id > target.lastReadMsgId)
          ) {
            const reconciled = getSet(reconciledOlderMsgIds, message.channelId);
            if (!reconciled.has(message.id)) {
              rememberBounded(reconciled, message.id);
              scheduleSilentRefresh(false);
            }
          }
          return;
        }
        dispatch({ type: "message_new", message, currentUserId: userId });
      } else {
        scheduleSilentRefresh(false);
      }
    }),
    client.onMessageUpdated((update) => {
      if (destroyed) return;
      dispatch({
        type: "message_updated",
        channelId: update.channelId,
        messageId: update.id,
        content: update.content,
        metadata: update.metadata,
        updatedAt: update.updatedAt,
      });
      // Edits can add, change, or remove metadata.visible_to on either the
      // latest preview or an older unread message; reconcile authoritatively.
      scheduleSilentRefresh(false);
    }),
    client.onMessageDeleted((channelId, messageId) => {
      if (destroyed) return;
      recordDeletionTombstone(channelId, messageId);
      const target = snapshot.channels.find((c) => c.id === channelId);
      if (!target) return;
      const hitLast = target.lastMessage?.id === messageId;
      if (hitLast) {
        dispatch({ type: "message_deleted", channelId, messageId });
      }
      if (hitLast || target.unreadCount > 0) {
        scheduleSilentRefresh(false);
      }
    }),
    client.onReadUpdate((channelId, userId, lastReadMsgId) => {
      if (destroyed) return;
      const currentUserId = client.userId ?? "";
      if (userId === currentUserId) {
        const prevKnown = knownReadByChannel.get(channelId) ?? 0;
        if (lastReadMsgId > prevKnown) {
          knownReadByChannel.set(channelId, lastReadMsgId);
        }
      }
      const target = snapshot.channels.find((c) => c.id === channelId);
      dispatch({
        type: "read_updated",
        channelId,
        userId,
        lastReadMsgId,
        currentUserId,
      });
      if (
        userId === currentUserId &&
        target?.lastMessage &&
        lastReadMsgId < target.lastMessage.id &&
        target.unreadCount > 0
      ) {
        scheduleSilentRefresh(false);
      }
    }),
    client.onChannelCapabilities((channelId, capabilities) => {
      if (destroyed) return;
      if (!capabilities.includes("channel.read")) {
        markRevoked(channelId);
        return;
      }
      revokedAt.delete(channelId);
      const known = snapshot.channels.some((c) => c.id === channelId);
      if (known) {
        dispatch({ type: "capabilities", channelId, capabilities });
      }
      // Capability changes can reflect channel status transitions (e.g. ended/archived)
      // or restored read access; reconcile the loaded window authoritatively.
      scheduleSilentRefresh(false);
    }),
    client.onParticipantJoined((channelId, participant) => {
      if (destroyed) return;
      const target = snapshot.channels.find((c) => c.id === channelId);
      if (target) {
        dispatch({ type: "participant_joined", channelId, participant });
        if (target.participants.length < target.participantCount) {
          scheduleSilentRefresh(false);
        }
      } else if (participant.userId === client.userId) {
        revokedAt.delete(channelId);
        scheduleSilentRefresh(false);
      }
    }),
    client.onParticipantUpdated((channelId, _userId, _role, participant) => {
      if (destroyed) return;
      dispatch({ type: "participant_updated", channelId, participant });
    }),
    client.onParticipantLeft((channelId, userId) => {
      if (destroyed) return;
      if (userId === client.userId) {
        markRevoked(channelId);
        return;
      }
      const target = snapshot.channels.find((c) => c.id === channelId);
      dispatch({
        type: "participant_left",
        channelId,
        userId,
        currentUserId: client.userId ?? "",
      });
      if (target && target.participants.length < target.participantCount) {
        scheduleSilentRefresh(false);
      }
    }),
    client.onConnectionStateChange((state) => {
      if (destroyed) return;
      if (state === "connected") {
        // Reconcile the full loaded window on connect/reconnect.
        scheduleSilentRefresh(false);
      }
    }),
    client.onIdentityReset((reason) => {
      if (destroyed) return;
      clearTimer();
      ++identityVersion;
      ++paginationEpoch;
      activeRefreshToken = null;
      activeLoadMoreToken = null;
      refreshDirty = false;
      refreshDirtyResetWindow = false;
      refreshReplay = [];
      lastErrorFromLoadMore = false;
      nextCursor = null;
      pagesLoaded = 1;
      revokedAt.clear();
      seenMsgIds.clear();
      seenEvictedMaxId.clear();
      deletedMsgIds.clear();
      reconciledDeletedMsgIds.clear();
      reconciledOlderMsgIds.clear();
      reconciledReadIds.clear();
      knownReadByChannel.clear();
      serverHighWaterMsgId.clear();
      deletedOverflowSeq = 0;
      if (reason === "unauthorized") {
        setSnapshot({
          channels: [],
          loading: false,
          loadingMore: false,
          hasMore: false,
          error: new AuthError(),
        });
        return;
      }
      setSnapshot({
        channels: [],
        loading: true,
        loadingMore: false,
        hasMore: false,
        error: null,
      });
      void runRefresh(false, true);
    }),
  ];

  // Initial load.
  void runRefresh(false, true);

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh: () => runRefresh(false, true),
    loadMore,
    retry: () =>
      lastErrorFromLoadMore && nextCursor !== null
        ? loadMore()
        : runRefresh(false, true),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimer();
      ++identityVersion;
      ++paginationEpoch;
      activeRefreshToken = null;
      activeLoadMoreToken = null;
      for (const unsub of unsubs) unsub();
      listeners.clear();
    },
  };
}

export interface UnreadSummarySnapshot {
  readonly unreadChannels: number;
  readonly unreadMessages: number;
  readonly capped: boolean;
  readonly loading: boolean;
  readonly error: Error | null;
}

export interface UnreadSummaryControllerOptions extends UnreadSummaryParams {
  refreshDebounceMs?: number;
}

export interface UnreadSummaryController {
  getSnapshot(): UnreadSummarySnapshot;
  subscribe(listener: () => void): Unsubscribe;
  refresh(): Promise<void>;
  destroy(): void;
}

/**
 * Live total-unread badge controller backed by `GET /chat/v1/channels/unread`.
 * Uses request-owned single-flight + dirty flag so sustained live bursts publish
 * without starving and old identity completions never disturb a new identity.
 */
export function createUnreadSummaryController(
  client: ChatClient,
  options: UnreadSummaryControllerOptions = {},
): UnreadSummaryController {
  const {
    status,
    type,
    refreshDebounceMs = DEFAULT_REFRESH_DEBOUNCE_MS,
  } = options;

  let snapshot: UnreadSummarySnapshot = {
    unreadChannels: 0,
    unreadMessages: 0,
    capped: false,
    loading: true,
    error: null,
  };
  let identityVersion = 0;
  let nextFlightToken = 0;
  let activeToken: number | null = null;
  let dirty = false;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const setSnapshot = (patch: Partial<UnreadSummarySnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    notify();
  };

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const handlePermanentRefusal = (error: unknown) => {
    clearTimer();
    ++identityVersion;
    activeToken = null;
    dirty = false;
    setSnapshot({
      unreadChannels: 0,
      unreadMessages: 0,
      capped: false,
      loading: false,
      error: toError(error),
    });
  };

  const fetchSummary = async (silent: boolean): Promise<void> => {
    if (destroyed) return;
    if (activeToken !== null) {
      dirty = true;
      return;
    }
    const myToken = ++nextFlightToken;
    activeToken = myToken;
    const ver = identityVersion;
    const epoch = client.identityEpoch;
    if (!silent) setSnapshot({ loading: true, error: null });

    const isStillCurrent = () =>
      !destroyed &&
      activeToken === myToken &&
      ver === identityVersion &&
      epoch === client.identityEpoch;

    try {
      const summary: UnreadSummary = await client.getUnreadSummary({
        status,
        type,
      });
      if (!isStillCurrent()) return;
      setSnapshot({
        unreadChannels: summary.unreadChannels,
        unreadMessages: summary.unreadMessages,
        capped: summary.capped,
        loading: false,
        error: null,
      });
    } catch (cause) {
      if (
        destroyed ||
        ver !== identityVersion ||
        epoch !== client.identityEpoch
      ) {
        return;
      }
      if (isPermanentDiscoveryRefusal(cause)) {
        broadcastDiscoveryRefusal(client, toError(cause), epoch);
        return;
      }
      if (!isStillCurrent()) return;
      if (isCancellation(cause)) {
        setSnapshot({ loading: false });
        return;
      }
      setSnapshot({ loading: false, error: toError(cause) });
    } finally {
      if (activeToken === myToken) {
        activeToken = null;
        if (
          !destroyed &&
          ver === identityVersion &&
          epoch === client.identityEpoch &&
          dirty
        ) {
          dirty = false;
          void fetchSummary(true);
        }
      }
    }
  };

  const scheduleRefresh = () => {
    if (destroyed) return;
    if (refreshDebounceMs <= 0) {
      void fetchSummary(true);
      return;
    }
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void fetchSummary(true);
    }, refreshDebounceMs);
  };

  const unsubs: Unsubscribe[] = [
    subscribeDiscoveryRefusal(client, (error, refusedEpoch) => {
      if (destroyed || refusedEpoch !== client.identityEpoch) return;
      handlePermanentRefusal(error);
    }),
    client.onMessage((message) => {
      const userId = client.userId ?? "";
      if (
        !destroyed &&
        message.id > 0 &&
        !message.isDeleted &&
        isVisibleTo(message, userId) &&
        (snapshot.capped ||
          snapshot.loading ||
          activeToken !== null ||
          (message.type !== "system" && message.senderId !== userId))
      ) {
        scheduleRefresh();
      }
    }),
    client.onMessageUpdated(() => {
      // Edits can add, change, or remove metadata.visible_to on unread messages.
      if (!destroyed) scheduleRefresh();
    }),
    client.onMessageDeleted(() => {
      if (!destroyed) scheduleRefresh();
    }),
    client.onReadUpdate((_channelId, userId) => {
      if (!destroyed && userId === client.userId) scheduleRefresh();
    }),
    client.onParticipantJoined((_channelId, participant) => {
      if (!destroyed && participant.userId === client.userId) scheduleRefresh();
    }),
    client.onParticipantLeft((_channelId, userId) => {
      if (!destroyed && userId === client.userId) scheduleRefresh();
    }),
    client.onChannelCapabilities(() => {
      if (!destroyed) scheduleRefresh();
    }),
    client.onConnectionStateChange((state) => {
      if (!destroyed && state === "connected") {
        scheduleRefresh();
      }
    }),
    client.onIdentityReset((reason) => {
      if (destroyed) return;
      clearTimer();
      ++identityVersion;
      activeToken = null;
      dirty = false;
      if (reason === "unauthorized") {
        setSnapshot({
          unreadChannels: 0,
          unreadMessages: 0,
          capped: false,
          loading: false,
          error: new AuthError(),
        });
        return;
      }
      setSnapshot({
        unreadChannels: 0,
        unreadMessages: 0,
        capped: false,
        loading: true,
        error: null,
      });
      void fetchSummary(false);
    }),
  ];

  void fetchSummary(false);

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh: () => fetchSummary(false),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimer();
      ++identityVersion;
      activeToken = null;
      for (const unsub of unsubs) unsub();
      listeners.clear();
    },
  };
}
