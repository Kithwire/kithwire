import type { ClientAction } from "../protocol/client-actions";
import { AuthError } from "../client/auth-error";
import type { IdentityReset } from "../client/chat-events";
import { HttpResponseError } from "../client/http";
import type { ChatClient } from "../client/types";
import { toError } from "../collection/channel-state";
import type { Channel } from "../types/channel";
import type { Message } from "../types/message";
import {
  applyParticipantChange,
  type ParticipantChange,
  reconcileSnapshot,
  subscribeParticipants,
  type VersionedParticipantChange,
} from "./participant-changes";
import { UnreadCounter } from "./unread-count";

/** Stops tracking when called; `reload` loads the channel again. */
export interface ChannelTracking {
  (): void;
  /** Load the channel again: a retry after `onError`, or a refresh. */
  reload(): void;
}

/**
 * A failure that may not recur once the connection returns: a network
 * failure, a timeout or a gateway error. A refusal (4xx) or a refused session
 * stands until something changes.
 */
function isTransient(cause: unknown): boolean {
  if (cause instanceof AuthError) return false;
  return !(cause instanceof HttpResponseError && cause.status < 500);
}

/**
 * A reloaded snapshot over the one tracked for the same identity. The client
 * channel routes answer no last message or unread count, so a snapshot whose
 * last message is missing or older keeps the tracked last message, and its
 * count never undoes messages counted since: the higher count stands.
 */
export function withTrackedActivity(
  snapshot: Channel,
  tracked: Channel | null,
): Channel {
  const last = tracked?.lastMessage;
  if (!tracked || !last) return snapshot;
  if (snapshot.lastMessage && snapshot.lastMessage.id >= last.id)
    return snapshot;
  return {
    ...snapshot,
    lastMessage: last,
    unreadCount: Math.max(snapshot.unreadCount, tracked.unreadCount),
  };
}

/**
 * The gateway answered that the channel is not the user's to see (403, 404,
 * 410): definitive until something changes, so a channel shown before must
 * no longer be shown.
 */
export function isAccessRefusal(cause: unknown): boolean {
  return (
    cause instanceof HttpResponseError &&
    (cause.status === 403 || cause.status === 404 || cause.status === 410)
  );
}

export interface ChannelListener {
  onChannel(channel: Channel): void;
  /**
   * The channel could not be loaded. `refused` (`isAccessRefusal`) means the
   * channel reported before is gone for this user: stop showing it.
   */
  onError(error: Error, refused: boolean): void;
  /**
   * The signed-in identity ended (`ChatClient.onIdentityReset`): the channel
   * reported so far was loaded for it and must not be shown any longer. The
   * next user's channel, or the reason there is none, follows.
   */
  onReset?(): void;
}

/**
 * A newer message becomes the channel's last message and, when someone else
 * sent it, one more unread message for `currentUserId`.
 */
export function withLatestMessage(
  channel: Channel,
  message: Message,
  currentUserId: string,
): Channel {
  const last = channel.lastMessage;
  if (last && last.id >= message.id) return channel;
  return {
    ...channel,
    lastMessage: message,
    unreadCount:
      channel.unreadCount + (message.senderId === currentUserId ? 0 : 1),
  };
}

/**
 * Load `channelId` and keep it current for `currentUserId`: participant and
 * capability events apply to the loaded snapshot (and are replayed onto one
 * that was loading), new messages update the last message,
 * and the unread count is the messages others sent after the user's
 * highest committed read (`UnreadCounter`: `read.updated` from any device,
 * and the stored receipts after a lost connection), whatever order reads,
 * messages and reloads arrive in. A reload keeps the last message tracked
 * so far when the snapshot carries none newer (`withTrackedActivity`). A
 * read the gateway did not commit announces nothing and lowers nothing. A load that failed transiently
 * (network, timeout, 5xx), and a snapshot that sat through a lost
 * connection, are loaded again when the connection returns. When the signed-in identity ends, the snapshot is dropped and
 * loaded again as whoever connected (`client.userId`), who is the current
 * user from then on; a refused session reports `AuthError` and loads again
 * once someone signs in. Returns the function that stops tracking; its
 * `reload` loads the channel again on request.
 */
export function trackChannel(
  client: ChatClient,
  channelId: string,
  currentUserId: string,
  listener: ChannelListener,
): ChannelTracking {
  let active = true;
  let failed = false;
  let connectedBefore = client.connectionState === "connected";
  let dropped = false;
  let user = currentUserId;
  let current: Channel | null = null;
  let inFlight = false;
  let reloadAfterward = false;
  let version = 0;
  let requests = 0;
  const changes = new Map<string, VersionedParticipantChange>();
  let capabilities: { version: number; values: ClientAction[] } | undefined;
  const unread = new UnreadCounter(() => user);
  // Bumped when the identity ends: an answer for the previous one is void.
  let identities = 0;
  const publish = (next: Channel) => {
    current = unread.apply(next);
    failed = false;
    listener.onChannel(current);
  };
  const hasParticipant = (userId: string) =>
    current?.participants.some((p) => p.userId === userId) ?? false;
  const missedUpdateSince = (started: number) =>
    [...changes.values()].some(
      (change) =>
        change.kind === "updated" &&
        change.version > started &&
        !hasParticipant(change.userId),
    );
  const refresh = () => {
    if (!active || inFlight) return;
    inFlight = true;
    reloadAfterward = false;
    const started = version;
    const request = ++requests;
    // An answer to an older request is a previous identity's.
    const wanted = () => active && request === requests;
    changes.clear();
    client
      .getChannel(channelId)
      .then((snapshot) => {
        if (!wanted()) return;
        unread.snapshot(snapshot, current);
        publish(
          withTrackedActivity(
            reconcileSnapshot(
              snapshot,
              changes.values(),
              started,
              capabilities,
            ),
            current,
          ),
        );
      })
      .catch((cause: unknown) => {
        if (!wanted()) return;
        failed = isTransient(cause);
        const refused = isAccessRefusal(cause);
        // Nothing the user may no longer see is updated or shown again.
        if (refused) current = null;
        listener.onError(toError(cause), refused);
      })
      .finally(() => {
        if (!wanted()) return;
        inFlight = false;
        if (reloadAfterward || missedUpdateSince(started)) refresh();
      });
  };
  const startOver = (reason: IdentityReset) => {
    if (!active) return;
    requests += 1;
    inFlight = false;
    current = null;
    capabilities = undefined;
    changes.clear();
    user = client.userId ?? user;
    identities += 1;
    unread.reset();
    // The next identity starts afresh: its first load is not a retry.
    failed = false;
    dropped = false;
    connectedBefore = false;
    listener.onReset?.();
    // A refused session has nothing to load until someone signs in again.
    if (reason === "unauthorized") listener.onError(new AuthError(), false);
    else refresh();
  };
  /** Reload even when a load is in flight: its snapshot may predate the read. */
  const reload = () => {
    if (inFlight) reloadAfterward = true;
    else refresh();
  };
  /** The user's own read, committed by the gateway. */
  const ownRead = (lastReadMsgId: number) => {
    if (unread.read(lastReadMsgId) && current) publish(current);
  };
  /** Reads another device committed while this client was away. */
  const recoverOwnRead = () => {
    const identity = identities;
    client.getReadReceipts(channelId).then(
      (receipts) => {
        if (!active || identity !== identities) return;
        const own = receipts.find((receipt) => receipt.userId === user);
        if (own) ownRead(own.lastReadMsgId);
      },
      // The snapshot's own reload reports what fails; the count waits for
      // the next read.
      () => {},
    );
  };
  const record = (change: ParticipantChange) => {
    if (!active) return;
    changes.set(change.userId, { ...change, version: ++version });
    if (current) publish(applyParticipantChange(current, change));
    if (change.kind === "updated" && !hasParticipant(change.userId)) refresh();
  };
  refresh();
  const unsubscribe = [
    client.onIdentityReset?.(startOver),
    client.onChannelCapabilities((id, values) => {
      if (!active || id !== channelId) return;
      capabilities = { version: ++version, values };
      if (current) publish({ ...current, myCapabilities: values });
    }),
    subscribeParticipants(client, channelId, record),
    client.onMessage((message) => {
      if (!active || message.channelId !== channelId) return;
      unread.message(message);
      if (current) publish(withLatestMessage(current, message, user));
    }),
    client.onReadUpdate((id, userId, lastReadMsgId) => {
      if (active && id === channelId && userId === user) ownRead(lastReadMsgId);
    }),
    client.onConnectionStateChange((state) => {
      if (!active) return;
      if (state !== "connected") {
        dropped ||= connectedBefore;
        return;
      }
      // Events were missed while away, and a failed load may succeed now.
      if (dropped) recoverOwnRead();
      if (failed || dropped) reload();
      connectedBefore = true;
      dropped = false;
    }),
  ];
  const stop = () => {
    active = false;
    for (const end of unsubscribe) end?.();
  };
  return Object.assign(stop, {
    reload: () => {
      if (active) reload();
    },
  });
}
