import { isVisibleTo } from "../cards/visibility";
import type { ClientAction } from "../protocol/client-actions";
import { CHANNEL_UNREAD_CAP } from "../protocol/limits";
import type { Channel, ChannelSummary, Participant } from "../types/channel";
import type { Message } from "../types/message";

export type ChannelListAction =
  | { type: "replace"; channels: ReadonlyArray<ChannelSummary> }
  | { type: "reconcile_page"; channels: ReadonlyArray<ChannelSummary> }
  | { type: "append_page"; channels: ReadonlyArray<ChannelSummary> }
  | { type: "upsert"; channel: ChannelSummary }
  | { type: "message_new"; message: Message; currentUserId: string }
  | {
      type: "message_updated";
      channelId: string;
      messageId: number;
      content: string;
      metadata: Record<string, unknown>;
      updatedAt: string;
    }
  | { type: "message_deleted"; channelId: string; messageId: number }
  | {
      type: "read_updated";
      channelId: string;
      userId: string;
      lastReadMsgId: number;
      currentUserId: string;
    }
  | {
      type: "capabilities";
      channelId: string;
      capabilities: ReadonlyArray<ClientAction>;
    }
  | { type: "participant_joined"; channelId: string; participant: Participant }
  | {
      type: "participant_updated";
      channelId: string;
      participant: Participant;
    }
  | {
      type: "participant_left";
      channelId: string;
      userId: string;
      currentUserId: string;
    }
  | { type: "remove"; channelId: string }
  | { type: "reset" };

const MAX_PREVIEW_PARTICIPANTS = 10;
const MAX_TITLE_PEERS = 3;

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Canonical cross-SDK display title for a channel row:
 * 1. `metadata.name` (trimmed non-empty)
 * 2. `metadata.title` (trimmed non-empty)
 * 3. Comma-joined display names of active participants other than `currentUserId`
 *    (up to 3, with ` +N` suffix for additional peers)
 * 4. `fallback` (default `"Channel"`). Never interprets opaque `channel.type`.
 */
export function resolveChannelTitle(
  channel: Pick<Channel, "metadata" | "participants"> & {
    participantCount?: number;
  },
  currentUserId: string | undefined,
  resolveName?: (userId: string) => string | undefined,
  fallback = "Channel",
): string {
  const fromName = trimmedString(channel.metadata?.["name"]);
  if (fromName) return fromName;
  const fromTitle = trimmedString(channel.metadata?.["title"]);
  if (fromTitle) return fromTitle;

  const peers = channel.participants.filter((p) => p.userId !== currentUserId);
  if (peers.length === 0) return fallback;

  const shown = peers.slice(0, MAX_TITLE_PEERS).map((p) => {
    const resolved = trimmedString(resolveName?.(p.userId));
    if (resolved) return resolved;
    const nick = trimmedString(p.nickname);
    if (nick) return nick;
    return p.userId;
  });
  const totalPeers = Math.max(
    peers.length,
    (channel.participantCount ?? channel.participants.length) -
      (currentUserId !== undefined ? 1 : 0),
  );
  const overflow = totalPeers - shown.length;
  return overflow > 0 ? `${shown.join(", ")} +${overflow}` : shown.join(", ");
}

/**
 * Honest total-unread badge text for `GET /chat/v1/channels/unread`.
 * Never shows `99+` when `capped` is caused only by >1,000 channels with low
 * observed unread counts: shows `"<n>+"` as a truthful lower bound instead.
 */
export function formatUnreadTotalBadge(
  unreadMessages: number,
  capped: boolean,
): string | null {
  if (unreadMessages <= 0) return null;
  if (unreadMessages > CHANNEL_UNREAD_CAP) return `${CHANNEL_UNREAD_CAP}+`;
  return capped ? `${unreadMessages}+` : String(unreadMessages);
}

/** Per-channel unread badge text (`1..99` or `99+`). */
export function formatChannelUnreadBadge(
  unreadCount: number,
  unreadCountCapped: boolean,
): string | null {
  if (unreadCount <= 0 && !unreadCountCapped) return null;
  if (unreadCountCapped || unreadCount > CHANNEL_UNREAD_CAP) {
    return `${CHANNEL_UNREAD_CAP}+`;
  }
  return String(unreadCount);
}

function timestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/**
 * Descending inbox order matching `GET /chat/v1/channels`:
 * parsed `lastActivityAt` instant DESC (never textual offset), then `id DESC`.
 */
export function compareChannelSummaries(
  a: ChannelSummary,
  b: ChannelSummary,
): number {
  if (a.lastActivityAt !== b.lastActivityAt) {
    const msA = timestampMs(a.lastActivityAt);
    const msB = timestampMs(b.lastActivityAt);
    if (msA !== msB) return msA > msB ? -1 : 1;
    // Equal instants (e.g. "+00:00" vs "Z") break ties strictly by id DESC, matching SQL.
  }
  if (a.id !== b.id) {
    return a.id > b.id ? -1 : 1;
  }
  return 0;
}

function sortChannels(channels: ChannelSummary[]): ChannelSummary[] {
  return [...channels].sort(compareChannelSummaries);
}

/** Enforces monotonic `lastReadMsgId` when applying an authoritative server row. */
function withMonotonicRead(
  existing: ChannelSummary | undefined,
  incoming: ChannelSummary,
): ChannelSummary {
  if (!existing?.lastReadMsgId) return incoming;
  if (
    incoming.lastReadMsgId !== undefined &&
    incoming.lastReadMsgId >= existing.lastReadMsgId
  ) {
    return incoming;
  }
  const lastReadMsgId = existing.lastReadMsgId;
  const caughtUp =
    incoming.lastMessage === undefined ||
    lastReadMsgId >= incoming.lastMessage.id;
  return {
    ...incoming,
    lastReadMsgId,
    unreadCount: caughtUp ? 0 : incoming.unreadCount,
    unreadCountCapped: caughtUp ? false : incoming.unreadCountCapped,
  };
}

function mergeAppendedPageEntry(
  existing: ChannelSummary,
  incoming: ChannelSummary,
): ChannelSummary {
  const existingMsgId = existing.lastMessage?.id ?? 0;
  const incomingMsgId = incoming.lastMessage?.id ?? 0;
  if (
    compareChannelSummaries(existing, incoming) < 0 ||
    existingMsgId > incomingMsgId
  ) {
    return existing;
  }
  return withMonotonicRead(existing, incoming);
}

function applyMessageNew(
  channels: ReadonlyArray<ChannelSummary>,
  message: Message,
  currentUserId: string,
): ChannelSummary[] {
  if (message.id <= 0 || message.isDeleted) {
    return channels as ChannelSummary[];
  }
  if (!isVisibleTo(message, currentUserId)) {
    return channels as ChannelSummary[];
  }
  const idx = channels.findIndex((c) => c.id === message.channelId);
  if (idx === -1) return channels as ChannelSummary[];
  const current = channels[idx]!;
  if (current.lastMessage?.id === message.id) {
    return channels as ChannelSummary[];
  }

  const isNewerLast =
    !current.lastMessage || message.id > current.lastMessage.id;
  const countsAsUnread =
    message.senderId !== currentUserId &&
    message.type !== "system" &&
    (current.lastReadMsgId === undefined || message.id > current.lastReadMsgId);

  if (!isNewerLast && !countsAsUnread) {
    return channels as ChannelSummary[];
  }

  let unreadCount = current.unreadCount;
  let unreadCountCapped = current.unreadCountCapped;
  if (countsAsUnread) {
    if (unreadCount >= CHANNEL_UNREAD_CAP) {
      unreadCount = CHANNEL_UNREAD_CAP;
      unreadCountCapped = true;
    } else {
      unreadCount += 1;
    }
  }

  // Match SQL's COALESCE(lm.created_at, c.created_at) where lm is the highest-ID
  // non-deleted message.
  const lastActivityAt = isNewerLast
    ? message.createdAt
    : current.lastActivityAt;

  const updated: ChannelSummary = {
    ...current,
    lastMessage: isNewerLast ? message : current.lastMessage,
    lastActivityAt,
    unreadCount,
    unreadCountCapped,
  };
  const next = [...channels];
  next[idx] = updated;
  return isNewerLast ? sortChannels(next) : next;
}

function applyParticipantUpsert(
  channels: ReadonlyArray<ChannelSummary>,
  channelId: string,
  participant: Participant,
  allowInsert: boolean,
): ChannelSummary[] {
  const idx = channels.findIndex((c) => c.id === channelId);
  if (idx === -1) return channels as ChannelSummary[];
  const current = channels[idx]!;
  const existingIdx = current.participants.findIndex(
    (p) => p.userId === participant.userId,
  );
  if (existingIdx !== -1) {
    const prev = current.participants[existingIdx]!;
    const merged: Participant = {
      ...prev,
      ...participant,
      nickname: participant.nickname ?? prev.nickname,
      profileUrl: participant.profileUrl ?? prev.profileUrl,
    };
    const participants = [...current.participants];
    participants[existingIdx] = merged;
    const next = [...channels];
    next[idx] = { ...current, participants };
    return next;
  }
  if (!allowInsert) return channels as ChannelSummary[];
  // Only increment participantCount when the preview list was complete; if it
  // was already truncated (> 10), avoid double-counting an existing hidden member.
  const previewComplete =
    current.participants.length === current.participantCount;
  const participants =
    current.participants.length < MAX_PREVIEW_PARTICIPANTS
      ? [...current.participants, participant]
      : current.participants;
  const next = [...channels];
  next[idx] = {
    ...current,
    participants,
    participantCount: previewComplete
      ? current.participantCount + 1
      : current.participantCount,
  };
  return next;
}

/**
 * Pure, cross-SDK state transition for an end-user channel list.
 * Preserves the input array reference on no-ops.
 * Verified by shared conformance fixtures across TypeScript, Swift, and Kotlin.
 */
export function channelListReducer(
  channels: ReadonlyArray<ChannelSummary>,
  action: ChannelListAction,
): ChannelSummary[] {
  switch (action.type) {
    case "reset":
      return channels.length === 0 ? (channels as ChannelSummary[]) : [];

    case "replace": {
      const seen = new Map<string, ChannelSummary>();
      for (const ch of action.channels) {
        if (!seen.has(ch.id)) seen.set(ch.id, ch);
      }
      return sortChannels([...seen.values()]);
    }

    case "reconcile_page": {
      const byId = new Map<string, ChannelSummary>();
      for (const ch of channels) byId.set(ch.id, ch);
      for (const incoming of action.channels) {
        byId.set(
          incoming.id,
          withMonotonicRead(byId.get(incoming.id), incoming),
        );
      }
      return sortChannels([...byId.values()]);
    }

    case "append_page": {
      if (action.channels.length === 0) return channels as ChannelSummary[];
      const byId = new Map<string, ChannelSummary>();
      for (const ch of channels) byId.set(ch.id, ch);
      for (const ch of action.channels) {
        const prev = byId.get(ch.id);
        byId.set(ch.id, prev ? mergeAppendedPageEntry(prev, ch) : ch);
      }
      return sortChannels([...byId.values()]);
    }

    case "upsert": {
      const next = channels.filter((c) => c.id !== action.channel.id);
      next.push(action.channel);
      return sortChannels(next);
    }

    case "remove": {
      if (!channels.some((c) => c.id === action.channelId)) {
        return channels as ChannelSummary[];
      }
      return channels.filter((c) => c.id !== action.channelId);
    }

    case "message_new":
      return applyMessageNew(channels, action.message, action.currentUserId);

    case "message_updated": {
      const idx = channels.findIndex((c) => c.id === action.channelId);
      if (idx === -1) return channels as ChannelSummary[];
      const current = channels[idx]!;
      if (current.lastMessage?.id !== action.messageId) {
        return channels as ChannelSummary[];
      }
      if (
        timestampMs(action.updatedAt) <
        timestampMs(current.lastMessage.updatedAt)
      ) {
        return channels as ChannelSummary[];
      }
      const next = [...channels];
      next[idx] = {
        ...current,
        lastMessage: {
          ...current.lastMessage,
          content: action.content,
          metadata: action.metadata,
          updatedAt: action.updatedAt,
        },
      };
      return next;
    }

    case "message_deleted": {
      const idx = channels.findIndex((c) => c.id === action.channelId);
      if (idx === -1) return channels as ChannelSummary[];
      const current = channels[idx]!;
      if (
        current.lastMessage?.id !== action.messageId ||
        current.lastMessage.isDeleted
      ) {
        return channels as ChannelSummary[];
      }
      const next = [...channels];
      next[idx] = {
        ...current,
        lastMessage: {
          ...current.lastMessage,
          isDeleted: true,
          content: "",
        },
      };
      return next;
    }

    case "read_updated": {
      if (action.userId !== action.currentUserId) {
        return channels as ChannelSummary[];
      }
      const idx = channels.findIndex((c) => c.id === action.channelId);
      if (idx === -1) return channels as ChannelSummary[];
      const current = channels[idx]!;
      if (
        current.lastReadMsgId !== undefined &&
        action.lastReadMsgId <= current.lastReadMsgId
      ) {
        return channels as ChannelSummary[];
      }
      const caughtUp =
        current.lastMessage === undefined ||
        action.lastReadMsgId >= current.lastMessage.id;
      const next = [...channels];
      next[idx] = {
        ...current,
        lastReadMsgId: action.lastReadMsgId,
        unreadCount: caughtUp ? 0 : current.unreadCount,
        unreadCountCapped: caughtUp ? false : current.unreadCountCapped,
      };
      return next;
    }

    case "capabilities": {
      const idx = channels.findIndex((c) => c.id === action.channelId);
      if (idx === -1) return channels as ChannelSummary[];
      if (!action.capabilities.includes("channel.read")) {
        return channels.filter((c) => c.id !== action.channelId);
      }
      const next = [...channels];
      next[idx] = {
        ...channels[idx]!,
        myCapabilities: [...action.capabilities],
      };
      return next;
    }

    case "participant_joined":
      return applyParticipantUpsert(
        channels,
        action.channelId,
        action.participant,
        true,
      );

    case "participant_updated":
      return applyParticipantUpsert(
        channels,
        action.channelId,
        action.participant,
        false,
      );

    case "participant_left": {
      if (action.userId === action.currentUserId) {
        if (!channels.some((c) => c.id === action.channelId)) {
          return channels as ChannelSummary[];
        }
        return channels.filter((c) => c.id !== action.channelId);
      }
      const idx = channels.findIndex((c) => c.id === action.channelId);
      if (idx === -1) return channels as ChannelSummary[];
      const current = channels[idx]!;
      if (!current.participants.some((p) => p.userId === action.userId)) {
        return channels as ChannelSummary[];
      }
      const next = [...channels];
      next[idx] = {
        ...current,
        participants: current.participants.filter(
          (p) => p.userId !== action.userId,
        ),
        participantCount: Math.max(0, current.participantCount - 1),
      };
      return next;
    }
  }
}
