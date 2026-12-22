import type { ClientAction } from "../protocol/client-actions";
import type { Message } from "./message";

export interface Participant {
  userId: string;
  role: string;
  metadata: Record<string, unknown>;
  joinedAt: string;
  leftAt?: string;
  /** For compatibility this is false even when the gateway omitted presence. */
  isOnline: boolean;
  /** False when isOnline is a fallback. Host-supplied booleans count as known by default. */
  presenceKnown?: boolean;
  /** True only when `metadata.agent === true`; the framework reads it for rendering, never for authorization. */
  isAgent: boolean;
  /**
   * The user's profile, as REST channel responses carry it: the nickname
   * (the user id when the user has none) and avatar of the Application's
   * user. Absent on participants that arrive in socket events.
   */
  nickname?: string;
  profileUrl?: string;
}

export interface Channel {
  id: string;
  type: string;
  status: "active" | "ended" | "archived";
  participants: Participant[];
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  lastMessage?: Message;
  unreadCount: number;
  myCapabilities?: ClientAction[];
}

export interface ChannelSummary extends Channel {
  /** Total active members in the channel (may exceed `participants.length` when > 10). */
  participantCount: number;
  /** ISO-8601 timestamp ordering the inbox (latest non-deleted message, or channel creation). */
  lastActivityAt: string;
  /** Highest message id the signed-in user has committed as read, if any. */
  lastReadMsgId?: number;
  /** True when the channel has more than `CHANNEL_UNREAD_CAP` (99) unread messages. */
  unreadCountCapped: boolean;
}

export interface ListChannelsParams {
  cursor?: string;
  limit?: number;
  status?: "active" | "ended" | "archived";
  type?: string;
}

export interface ChannelListPage {
  channels: ChannelSummary[];
  nextCursor: string | null;
}

export interface UnreadSummaryParams {
  status?: "active" | "ended" | "archived";
  type?: string;
}

export interface UnreadSummary {
  unreadChannels: number;
  unreadMessages: number;
  capped: boolean;
}

export interface CreateChannelParams {
  type: string;
  participants: Array<{
    userId: string;
    role: string;
    metadata?: Record<string, unknown>;
  }>;
  metadata?: Record<string, unknown>;
}

export interface UpdateChannelParams {
  status?: "active" | "ended" | "archived";
  metadata?: Record<string, unknown>;
}

export interface AddParticipantParams {
  userId: string;
  role: string;
  metadata?: Record<string, unknown>;
}
