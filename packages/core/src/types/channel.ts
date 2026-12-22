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
