import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useRef,
  useState,
} from "react";
import {
  AuthError,
  CHANNEL_UNREAD_CAP,
  type ChannelSummary,
  type ListChannelsParams,
  type Message,
  type Participant,
  attachmentKind,
  formatChannelUnreadBadge,
  isSameLocalDay,
  isVisibleTo,
  resolveChannelTitle,
} from "@kithwire/chat-core";
import { useChannels } from "../hooks/useChannels";
import { useUserNames } from "../hooks/useUserNames";
import { useLocalization } from "../localization/provider";
import type { ChatStringSet } from "../localization/types";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";
import { Avatar } from "./Avatar";

export interface KithwireChannelListItemMeta {
  selected: boolean;
  onSelect: () => void;
}

export interface KithwireChannelListProps {
  selectedChannelId?: string;
  onSelectChannel?: (channel: ChannelSummary) => void;
  status?: ListChannelsParams["status"];
  type?: string;
  limit?: number;
  className?: string;
  renderItem?: (
    channel: ChannelSummary,
    meta: KithwireChannelListItemMeta,
  ) => ReactNode;
  renderEmpty?: () => ReactNode;
  renderHeader?: () => ReactNode;
  ariaLabel?: string;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function otherParticipantsOf(
  channel: ChannelSummary,
  currentUserId: string,
): Participant[] {
  const active = channel.participants.filter(
    (participant) =>
      participant.userId !== currentUserId && !participant.leftAt,
  );
  if (active.length > 0) return active;
  return channel.participants.filter(
    (participant) => participant.userId !== currentUserId,
  );
}

function visibleLastMessage(
  channel: ChannelSummary,
  currentUserId: string,
): Message | undefined {
  const last = channel.lastMessage;
  if (!last || !isVisibleTo(last, currentUserId)) return undefined;
  return last;
}

function attachmentPreviewLabel(
  message: Message,
  strings: ChatStringSet,
): string | undefined {
  const first = message.attachments?.[0];
  if (!first) {
    return message.type === "file" ? strings.ATTACHMENT : undefined;
  }
  const kind = attachmentKind(first);
  if (kind === "image") return strings.PHOTO;
  if (kind === "video") return strings.VIDEO;
  return nonEmptyString(first.fileName) ?? strings.ATTACHMENT;
}

function resolveLastMessagePreview(
  last: Message | undefined,
  strings: ChatStringSet,
): string {
  if (!last) return strings.NO_MESSAGES;
  if (last.isDeleted) return strings.MESSAGE_DELETED;

  const text = nonEmptyString(last.content);
  if (text) return text;

  const attachmentLabel = attachmentPreviewLabel(last, strings);
  if (attachmentLabel) return attachmentLabel;

  if (last.type === "custom") {
    return nonEmptyString(last.metadata["title"]) ?? strings.NO_MESSAGES;
  }
  return strings.NO_MESSAGES;
}

function formatChannelTimestamp(iso: string, strings: ChatStringSet): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  if (isSameLocalDay(iso, now.toISOString())) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameLocalDay(iso, yesterday.toISOString())) {
    return strings.DATE_YESTERDAY;
  }
  const diffDays = (now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24);
  if (diffDays > 0 && diffDays < 7) {
    return date.toLocaleDateString([], { weekday: "short" });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return date.toLocaleDateString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function resolveActiveIndex(
  channels: ReadonlyArray<ChannelSummary>,
  focusedChannelId: string | null,
  selectedChannelId: string | undefined,
): number {
  if (channels.length === 0) return -1;
  if (focusedChannelId) {
    const idx = channels.findIndex((c) => c.id === focusedChannelId);
    if (idx !== -1) return idx;
  }
  if (selectedChannelId) {
    const idx = channels.findIndex((c) => c.id === selectedChannelId);
    if (idx !== -1) return idx;
  }
  return 0;
}

function ChannelListLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      data-testid="channel-list-loading"
      className="kithwire-channel-list-loading"
    >
      <span className="kithwire-channel-list-status-text">{label}</span>
      <div className="kithwire-channel-list-skeletons" aria-hidden="true">
        {[0, 1].map((rowIndex) => (
          <div className="kithwire-channel-list-skeleton-row" key={rowIndex}>
            <span className="kithwire-channel-list-skeleton-avatar" />
            <span className="kithwire-channel-list-skeleton-lines">
              <span className="kithwire-channel-list-skeleton-line" />
              <span className="kithwire-channel-list-skeleton-line-short" />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ChannelListError({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      data-testid="channel-list-error"
      className="kithwire-channel-list-error"
    >
      <span className="kithwire-channel-list-error-text">{message}</span>
      <button
        type="button"
        className="kithwire-channel-list-retry"
        onClick={onRetry}
      >
        {retryLabel}
      </button>
    </div>
  );
}

interface ChannelListRowProps {
  channel: ChannelSummary;
  selected: boolean;
  tabIndex: number;
  currentUserId: string;
  strings: ChatStringSet;
  userNames: (userId: string, carried?: string) => string | undefined;
  renderItem?: KithwireChannelListProps["renderItem"];
  setRowRef: (el: HTMLDivElement | null) => void;
  onSelect: () => void;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

function ChannelListRow({
  channel,
  selected,
  tabIndex,
  currentUserId,
  strings,
  userNames,
  renderItem,
  setRowRef,
  onSelect,
  onFocus,
  onKeyDown,
}: ChannelListRowProps) {
  if (renderItem) {
    return (
      <div
        ref={setRowRef}
        role="option"
        aria-selected={selected}
        tabIndex={tabIndex}
        data-selected={selected || undefined}
        data-testid={`channel-list-item-${channel.id}`}
        className="kithwire-channel-list-custom-item"
        onFocus={onFocus}
        onKeyDown={onKeyDown}
      >
        {renderItem(channel, { selected, onSelect })}
      </div>
    );
  }

  const others = otherParticipantsOf(channel, currentUserId);
  const peer = others[0];
  const isAgent =
    others.length === 1 &&
    channel.participantCount <= 2 &&
    Boolean(others[0]?.isAgent);
  const title = resolveChannelTitle(
    channel,
    currentUserId,
    userNames,
    strings.HEADER_TITLE(channel),
  );
  const last = visibleLastMessage(channel, currentUserId);
  const preview = resolveLastMessagePreview(last, strings);
  const timestampIso = last?.createdAt ?? channel.lastActivityAt;
  const formattedTime = formatChannelTimestamp(timestampIso, strings);
  const unreadText = formatChannelUnreadBadge(
    channel.unreadCount,
    channel.unreadCountCapped,
  );
  const unreadCapped =
    channel.unreadCountCapped || channel.unreadCount > CHANNEL_UNREAD_CAP;
  const unreadLabel =
    unreadText !== null
      ? strings.UNREAD_COUNT_LABEL(
          unreadCapped ? CHANNEL_UNREAD_CAP : channel.unreadCount,
          unreadCapped,
        )
      : undefined;
  const optionAriaLabel = [title, preview, formattedTime, unreadLabel]
    .filter(Boolean)
    .join(", ");

  return (
    <div
      ref={setRowRef}
      role="option"
      aria-selected={selected}
      aria-label={optionAriaLabel}
      tabIndex={tabIndex}
      data-selected={selected || undefined}
      data-testid={`channel-list-item-${channel.id}`}
      className="kithwire-channel-list-item"
      onClick={onSelect}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
    >
      <Avatar
        name={title}
        url={peer?.profileUrl}
        isAgent={isAgent}
        showAgentBadge={false}
        className="kithwire-channel-list-avatar"
      />
      <div className="kithwire-channel-list-content">
        <div className="kithwire-channel-list-top">
          <span
            className="kithwire-channel-list-title"
            data-testid="channel-list-title"
          >
            {title}
          </span>
          {formattedTime && (
            <time
              dateTime={timestampIso}
              className="kithwire-channel-list-time"
              data-testid="channel-list-time"
            >
              {formattedTime}
            </time>
          )}
        </div>
        <div className="kithwire-channel-list-bottom">
          <span
            className="kithwire-channel-list-preview"
            data-testid="channel-list-preview"
          >
            {preview}
          </span>
          {unreadText !== null && (
            <span
              className="kithwire-channel-list-unread"
              data-testid="channel-list-unread"
              aria-hidden="true"
            >
              {unreadText}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

interface ChannelListFooterProps {
  error: Error | null;
  hasMore: boolean;
  loadingMore: boolean;
  strings: ChatStringSet;
  onRetry: () => void;
  onLoadMore: () => void;
}

function ChannelListFooter({
  error,
  hasMore,
  loadingMore,
  strings,
  onRetry,
  onLoadMore,
}: ChannelListFooterProps) {
  return (
    <>
      {error && (
        <div
          role="alert"
          data-testid="channel-list-inline-error"
          className="kithwire-channel-list-inline-error"
        >
          <span className="kithwire-channel-list-error-text">
            {strings.CHANNELS_UNAVAILABLE}
          </span>
          <button
            type="button"
            className="kithwire-channel-list-retry"
            onClick={onRetry}
          >
            {strings.RETRY}
          </button>
        </div>
      )}
      {hasMore && (
        <div className="kithwire-channel-list-footer">
          <button
            type="button"
            className="kithwire-channel-list-load-more"
            data-testid="channel-list-load-more"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? strings.LOADING : strings.LOAD_MORE}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Live, accessible channel list backed by `useChannels`. Displays avatars,
 * titles, last message previews, concise timestamps, unread badges (up to
 * `99+`), keyboard listbox navigation, pagination, and loading/empty/error
 * states.
 */
export function KithwireChannelList({
  selectedChannelId,
  onSelectChannel,
  status,
  type,
  limit,
  className,
  renderItem,
  renderEmpty,
  renderHeader,
  ariaLabel,
}: KithwireChannelListProps) {
  const { currentUserId, connectionState } = useKithwireChatContext();
  const strings = useLocalization();
  const userNames = useUserNames();
  const {
    channels,
    loading,
    loadingMore,
    hasMore,
    error,
    refresh,
    loadMore,
    retry,
  } = useChannels({ status, type, limit });
  const isUnauthorized =
    connectionState === "unauthorized" || error instanceof AuthError;

  const [focusedChannelId, setFocusedChannelId] = useState<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const activeIndex = resolveActiveIndex(
    channels,
    focusedChannelId,
    selectedChannelId,
  );

  const moveFocus = useCallback(
    (nextIndex: number) => {
      const target = channels[nextIndex];
      if (!target) return;
      setFocusedChannelId(target.id);
      rowRefs.current.get(target.id)?.focus();
    },
    [channels],
  );

  const handleRowKeyDown = useCallback(
    (
      event: KeyboardEvent<HTMLDivElement>,
      index: number,
      channel: ChannelSummary,
    ) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        moveFocus(Math.min(index + 1, channels.length - 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        moveFocus(Math.max(index - 1, 0));
      } else if (event.key === "Home") {
        event.preventDefault();
        moveFocus(0);
      } else if (event.key === "End") {
        event.preventDefault();
        moveFocus(channels.length - 1);
      } else if (event.key === "Enter" || event.key === " ") {
        if (renderItem && event.target !== event.currentTarget) return;
        event.preventDefault();
        setFocusedChannelId(channel.id);
        onSelectChannel?.(channel);
      }
    },
    [channels.length, moveFocus, onSelectChannel, renderItem],
  );

  const handleRefresh = () => {
    void refresh();
  };
  const handleLoadMore = () => {
    void loadMore();
  };
  const handleRetry = () => {
    void retry();
  };

  const renderContent = () => {
    if (isUnauthorized) {
      return (
        <div
          role="alert"
          data-testid="channel-list-unauthorized"
          className="kithwire-channel-list-error"
        >
          <span className="kithwire-channel-list-error-text">
            {strings.CONNECTION_UNAUTHORIZED}
          </span>
        </div>
      );
    }
    if (loading && channels.length === 0) {
      return <ChannelListLoading label={strings.LOADING} />;
    }
    if (error && channels.length === 0) {
      return (
        <ChannelListError
          message={strings.CHANNELS_UNAVAILABLE}
          retryLabel={strings.RETRY}
          onRetry={() => void refresh()}
        />
      );
    }
    if (channels.length === 0) {
      return (
        <div
          data-testid="channel-list-empty"
          className="kithwire-channel-list-empty"
        >
          {renderEmpty ? renderEmpty() : strings.NO_CHANNELS}
        </div>
      );
    }
    return (
      <div className="kithwire-channel-list-body">
        <div
          role="listbox"
          aria-label={ariaLabel ?? strings.CHANNEL_LIST}
          className="kithwire-channel-list-items"
          data-testid="channel-list-listbox"
        >
          {channels.map((channel, index) => (
            <ChannelListRow
              key={channel.id}
              channel={channel}
              selected={channel.id === selectedChannelId}
              tabIndex={index === activeIndex ? 0 : -1}
              currentUserId={currentUserId}
              strings={strings}
              userNames={userNames}
              renderItem={renderItem}
              setRowRef={(el) => {
                if (el) rowRefs.current.set(channel.id, el);
                else rowRefs.current.delete(channel.id);
              }}
              onSelect={() => {
                setFocusedChannelId(channel.id);
                onSelectChannel?.(channel);
              }}
              onFocus={() => setFocusedChannelId(channel.id)}
              onKeyDown={(event) => handleRowKeyDown(event, index, channel)}
            />
          ))}
        </div>
        <ChannelListFooter
          error={error}
          hasMore={hasMore}
          loadingMore={loadingMore}
          strings={strings}
          onRetry={handleRetry}
          onLoadMore={handleLoadMore}
        />
      </div>
    );
  };

  return (
    <div
      className={["kithwire-channel-list", className].filter(Boolean).join(" ")}
      data-testid="kithwire-channel-list"
      aria-busy={(!isUnauthorized && loading) || undefined}
    >
      {renderHeader && (
        <div className="kithwire-channel-list-header">{renderHeader()}</div>
      )}
      {renderContent()}
    </div>
  );
}
