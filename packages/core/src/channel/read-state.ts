import type { ChatClient } from "../client/types";
import { isVisibleTo } from "../cards/visibility";
import type { Message } from "../types/message";

/**
 * The highest message id any other participant has read: the signed-in
 * user's own messages up to it have been seen by someone. In a group this
 * means "read by at least one other person".
 */
export function readByOthersUpTo(
  receipts: ReadonlyMap<string, number>,
  currentUserId: string,
): number {
  let highest = 0;
  for (const [userId, lastReadMsgId] of receipts)
    if (userId !== currentUserId && lastReadMsgId > highest)
      highest = lastReadMsgId;
  return highest;
}

/**
 * The newest stored message someone else sent that the user may see: the
 * receipt a user gives by looking at it. Undefined while there is none;
 * pending sends and Stream placeholders have no id to acknowledge, and a
 * message whose `visible_to` leaves the user out is never shown to them.
 */
export function newestReadableId(
  messages: readonly Message[],
  currentUserId: string,
): number | undefined {
  let newest: number | undefined;
  for (const message of messages)
    if (
      message.id > 0 &&
      message.senderId !== currentUserId &&
      isVisibleTo(message, currentUserId) &&
      (newest === undefined || message.id > newest)
    )
      newest = message.id;
  return newest;
}

/** Marks a channel read from what the user is looking at. */
export interface ReadMarker {
  /** The messages whose rows are on screen now; replaces the previous set. */
  viewing(messages: readonly Message[]): void;
  /**
   * Whether the user is looking at the screen: the page is visible (web),
   * the app is active and this screen has focus (React Native).
   */
  attending(attending: boolean): void;
  /**
   * Whether reads are marked automatically at all. Turned off, the rows
   * recorded so far are forgotten: nothing is marked when the user returns,
   * and turned on again, only rows reported after that count.
   */
  enabled(enabled: boolean): void;
  /** The gateway committed the user's read up to `lastReadMsgId`. */
  committed(lastReadMsgId: number): void;
  /**
   * Something that may have refused a read has changed (the connection
   * recovered, the channel's capabilities changed): a read attempted but
   * not committed is attempted again, once, for the rows on screen.
   */
  retry(): void;
}

/**
 * Sends `mark(id)` for the newest message on screen that someone else sent
 * and the user may see, while the user is attending and marking is enabled,
 * never backwards. An id is attempted once; only `retry()` attempts one the
 * gateway has not committed again. Rows scrolled out of view, a hidden page
 * or a covered screen mark nothing; an empty or filtered timeline marks
 * nothing.
 */
export function createReadMarker(
  currentUserId: string,
  mark: (lastReadMsgId: number) => void,
  attendingAtFirst = true,
): ReadMarker {
  let isAttending = attendingAtFirst;
  let isEnabled = true;
  let onScreen: number | undefined;
  let attempted = 0;
  let committed = 0;
  const update = () => {
    if (!isEnabled || !isAttending || onScreen === undefined) return;
    if (onScreen <= attempted || onScreen <= committed) return;
    attempted = onScreen;
    mark(onScreen);
  };
  return {
    viewing(messages) {
      onScreen = isEnabled
        ? newestReadableId(messages, currentUserId)
        : undefined;
      update();
    },
    attending(attending) {
      isAttending = attending;
      update();
    },
    enabled(enabled) {
      isEnabled = enabled;
      if (!enabled) onScreen = undefined;
    },
    committed(lastReadMsgId) {
      committed = Math.max(committed, lastReadMsgId);
    },
    retry() {
      if (attempted <= committed) return;
      attempted = committed;
      update();
    },
  };
}

/**
 * Feeds `marker` what decides whether a read must be attempted again: the
 * user's own committed reads of `channelId` (from any device), and the
 * events after which a refused read may succeed (a connection that comes
 * back, a change of the channel's capabilities). Returns the unsubscribe.
 */
export function followReadMarker(
  client: Pick<
    ChatClient,
    | "connectionState"
    | "onReadUpdate"
    | "onConnectionStateChange"
    | "onChannelCapabilities"
  >,
  channelId: string,
  currentUserId: string,
  marker: ReadMarker,
): () => void {
  let wasConnected = client.connectionState === "connected";
  const stops = [
    client.onReadUpdate((id, userId, lastReadMsgId) => {
      if (id === channelId && userId === currentUserId)
        marker.committed(lastReadMsgId);
    }),
    client.onConnectionStateChange((state) => {
      const recovered = state === "connected" && !wasConnected;
      wasConnected = state === "connected";
      if (recovered) marker.retry();
    }),
    client.onChannelCapabilities((id) => {
      if (id === channelId) marker.retry();
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
