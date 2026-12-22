"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AuthError,
  Avatar,
  CHANNEL_UNREAD_CAP,
  type ChannelSummary,
  formatChannelUnreadBadge,
  formatUnreadTotalBadge,
  isVisibleTo,
  resolveChannelTitle,
  useChannels,
  useKithwireChatContext,
  useTotalUnreadCount,
  useUserNames,
} from "@kithwire/chat-react";
import { findChannel, findUser, seedUserName } from "./seed";
import { type AppearanceSetting, useAppearance, useSignOut } from "./providers";

function resolveSidebarTitle(
  channel: ChannelSummary,
  currentUserId: string,
  nameOf: (userId: string) => string | undefined,
): string {
  const fallback = findChannel(channel.id)?.name ?? channel.type;
  return resolveChannelTitle(
    channel,
    currentUserId,
    (userId) => nameOf(userId) ?? seedUserName(userId),
    fallback,
  );
}

/**
 * App shell used by all authenticated routes. Provides a sidebar with
 * the current user + live channel list and unread counts, and renders
 * the route's content in the main pane.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { currentUserId } = useKithwireChatContext();
  const signOut = useSignOut();
  const { appearance, setAppearance } = useAppearance();
  const pathname = usePathname();
  const user = findUser(currentUserId);
  // Channel links keep the screen in use: hooks (/chat) or <KithwireChannel>.
  const base = pathname.startsWith("/connected/") ? "/connected" : "/chat";
  const conversationOpen = /^\/(chat|connected)\//.test(pathname);

  return (
    <div className={`shell${conversationOpen ? " conversation-open" : ""}`}>
      <aside className="sidebar">
        <div className="sidebar-header">
          <Avatar className="avatar" name={user?.displayName ?? "?"} />
          <div>
            <div className="name">{user?.displayName ?? "Signed in"}</div>
            <div className="subtitle">Kithwire</div>
          </div>
        </div>

        <SidebarChannels
          base={base}
          pathname={pathname}
          currentUserId={currentUserId}
        />

        <div className="sidebar-footer">
          <div
            className="appearance-toggle"
            role="radiogroup"
            aria-label="Appearance"
          >
            {(["system", "light", "dark"] as const).map((option) => {
              const label =
                option === "system"
                  ? "Auto"
                  : option === "light"
                    ? "Light"
                    : "Dark";
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={appearance === option}
                  className={
                    appearance === option
                      ? "appearance-option active"
                      : "appearance-option"
                  }
                  onClick={() => setAppearance(option as AppearanceSetting)}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <button type="button" className="sign-out-button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </aside>

      <main>{children}</main>
    </div>
  );
}

function SidebarChannels({
  base,
  pathname,
  currentUserId,
}: {
  base: string;
  pathname: string;
  currentUserId: string;
}) {
  const { connectionState } = useKithwireChatContext();
  const nameOf = useUserNames();
  const {
    channels,
    loading,
    loadingMore,
    hasMore,
    error,
    refresh,
    loadMore,
    retry,
  } = useChannels();
  const { unreadMessages, capped } = useTotalUnreadCount();
  const isUnauthorized =
    connectionState === "unauthorized" || error instanceof AuthError;
  const totalUnreadBadge = formatUnreadTotalBadge(unreadMessages, capped);
  const handleRefresh = () => {
    void refresh();
  };
  const handleLoadMore = () => {
    void loadMore();
  };
  const handleRetry = () => {
    void retry();
  };

  return (
    <nav aria-label="Channels">
      <div className="sidebar-section sidebar-section-row">
        <span>Channels</span>
        {totalUnreadBadge !== null && (
          <span className="channel-unread" data-testid="total-unread">
            <span aria-hidden="true">{totalUnreadBadge}</span>
            <span className="visually-hidden">
              {unreadMessages > CHANNEL_UNREAD_CAP
                ? `More than ${CHANNEL_UNREAD_CAP} total unread messages`
                : capped
                  ? `At least ${unreadMessages} total unread ${unreadMessages === 1 ? "message" : "messages"}`
                  : `${unreadMessages} total unread ${unreadMessages === 1 ? "message" : "messages"}`}
            </span>
          </span>
        )}
      </div>
      {isUnauthorized ? (
        <div
          className="sidebar-status"
          role="alert"
          data-testid="sidebar-unauthorized"
        >
          <span>Session ended. Sign in again.</span>
        </div>
      ) : loading && channels.length === 0 ? (
        <div className="sidebar-status" role="status">
          Loading…
        </div>
      ) : error && channels.length === 0 ? (
        <div className="sidebar-status" role="alert">
          <span>Channels couldn&apos;t be loaded</span>
          <button
            type="button"
            className="sidebar-action"
            onClick={() => void refresh()}
          >
            Retry
          </button>
        </div>
      ) : channels.length === 0 ? (
        <div className="sidebar-status" data-testid="sidebar-empty">
          No conversations yet
        </div>
      ) : (
        <>
          <ul className="channel-list">
            {channels.map((ch) => (
              <SidebarChannelItem
                key={ch.id}
                channel={ch}
                base={base}
                pathname={pathname}
                currentUserId={currentUserId}
                nameOf={nameOf}
              />
            ))}
          </ul>
          {error && (
            <div
              className="sidebar-status"
              role="alert"
              data-testid="sidebar-inline-error"
            >
              <span>Channels couldn&apos;t be loaded</span>
              <button
                type="button"
                className="sidebar-action"
                onClick={handleRetry}
              >
                Retry
              </button>
            </div>
          )}
          {hasMore && (
            <div className="sidebar-load-more">
              <button
                type="button"
                className="sidebar-action"
                disabled={loadingMore}
                onClick={handleLoadMore}
              >
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </>
      )}
    </nav>
  );
}

function SidebarChannelItem({
  channel,
  base,
  pathname,
  currentUserId,
  nameOf,
}: {
  channel: ChannelSummary;
  base: string;
  pathname: string;
  currentUserId: string;
  nameOf: (userId: string) => string | undefined;
}) {
  const href = `${base}/${channel.id}`;
  const active = pathname === href;
  const title = resolveSidebarTitle(channel, currentUserId, nameOf);
  const peer = channel.participants.find(
    (p) => p.userId !== currentUserId && !p.leftAt,
  );
  return (
    <li>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        className={`channel-item${active ? " active" : ""}`}
      >
        <Avatar
          className="channel-avatar"
          name={title}
          url={peer?.profileUrl}
          showAgentBadge={false}
        />
        <ChannelSummaryRow
          channel={channel}
          name={title}
          currentUserId={currentUserId}
        />
      </Link>
    </li>
  );
}

function ChannelSummaryRow({
  channel,
  name,
  currentUserId,
}: {
  channel: ChannelSummary;
  name: string;
  currentUserId: string;
}) {
  const last =
    channel.lastMessage && isVisibleTo(channel.lastMessage, currentUserId)
      ? channel.lastMessage
      : undefined;
  const unreadLabel = formatChannelUnreadBadge(
    channel.unreadCount,
    channel.unreadCountCapped,
  );
  const unreadCapped =
    channel.unreadCountCapped || channel.unreadCount > CHANNEL_UNREAD_CAP;
  return (
    <span className="channel-summary">
      <span className="channel-name">{name}</span>
      {last && (
        <span className="channel-preview">
          {last.isDeleted
            ? "Message deleted"
            : last.content || last.attachments?.[0]?.fileName || "Attachment"}
        </span>
      )}
      <span className="channel-meta">
        {last && (
          <time dateTime={last.createdAt}>
            {new Date(last.createdAt).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        )}
        {unreadLabel !== null && (
          <span className="channel-unread">
            <span aria-hidden="true">{unreadLabel}</span>
            <span className="visually-hidden">
              {unreadCapped
                ? `More than ${CHANNEL_UNREAD_CAP} unread messages`
                : `${channel.unreadCount} unread ${channel.unreadCount === 1 ? "message" : "messages"}`}
            </span>
          </span>
        )}
      </span>
    </span>
  );
}
