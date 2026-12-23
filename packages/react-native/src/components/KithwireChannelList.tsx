import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  type FlatListProps,
  type ListRenderItemInfo,
  Pressable,
  RefreshControl,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import {
  AuthError,
  CHANNEL_UNREAD_CAP,
  type ChannelSummary,
  formatChannelUnreadBadge,
  isVisibleTo,
  type ListChannelsParams,
  type Message,
  resolveChannelTitle,
} from "@kithwire/chat-core";
import { useChannels } from "../hooks/useChannels";
import { useUserNames } from "../hooks/useUserNames";
import { useLocalization } from "../localization/provider";
import type { ChatStringSet } from "../localization/types";
import { useKithwireChatContext } from "../providers/ChatProvider";
import { useTheme } from "../providers/ThemeProvider";
import type { UserNameLookup } from "../providers/user-names";
import { cacheThemeStyles } from "../theme/cacheThemeStyles";
import type { ChatTheme } from "../theme/types";
import { useFontScaleKey } from "../theme/use-font-scale";
import { Avatar } from "./Avatar";

export interface KithwireChannelListProps {
  selectedChannelId?: string;
  onSelectChannel?: (channel: ChannelSummary) => void;
  status?: ListChannelsParams["status"];
  type?: string;
  limit?: number;
  renderItem?: FlatListProps<ChannelSummary>["renderItem"];
  ListEmptyComponent?: FlatListProps<ChannelSummary>["ListEmptyComponent"];
  ListHeaderComponent?: FlatListProps<ChannelSummary>["ListHeaderComponent"];
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function resolvePeer(channel: ChannelSummary, currentUserId: string) {
  return (
    channel.participants.find((p) => p.userId !== currentUserId) ??
    channel.participants[0]
  );
}

function resolveLastMessagePreview(
  last: Message | undefined,
  strings: ChatStringSet,
): string {
  if (!last) return "";
  if (last.isDeleted) return strings.MESSAGE_DELETED;
  const text = last.content.trim();
  if (text) return text;
  if (last.attachments && last.attachments.length > 0) {
    return last.attachments[0]?.fileName || strings.ATTACHMENT;
  }
  if (last.type === "file") return strings.ATTACHMENT;
  return "";
}

function formatChannelTimestamp(iso: string, strings: ChatStringSet): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  if (isSameCalendarDay(d, now)) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameCalendarDay(d, yesterday)) {
    return strings.DATE_YESTERDAY;
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return d.toLocaleDateString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Connected channel list backed by `useChannels`. Displays avatars, resolved
 * titles, last message previews, timestamps, unread pills, pull-to-refresh,
 * pagination, and loading/empty/error states using Standard theme tokens.
 */
export function KithwireChannelList({
  selectedChannelId,
  onSelectChannel,
  status,
  type,
  limit,
  renderItem,
  ListEmptyComponent,
  ListHeaderComponent,
  style,
  contentContainerStyle,
  testID = "kithwire-channel-list",
}: KithwireChannelListProps) {
  const theme = useTheme();
  const styles = makeStyles(theme);
  const strings = useLocalization();
  const fontScaleKey = useFontScaleKey();
  const { currentUserId } = useKithwireChatContext();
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
  } = useChannels({ status, type, limit });

  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void refresh().finally(() => {
      if (mountedRef.current) setRefreshing(false);
    });
  }, [refresh]);

  const handleRetry = useCallback(() => {
    void retry();
  }, [retry]);

  const handleInlineRetry = useCallback(() => {
    void retry();
  }, [retry]);

  const handleEndReached = useCallback(() => {
    if (hasMore && !loadingMore && !loading && error === null) {
      void loadMore();
    }
  }, [hasMore, loadingMore, loading, error, loadMore]);

  const defaultRenderItem = useCallback(
    ({ item }: ListRenderItemInfo<ChannelSummary>) => (
      <ChannelRow
        channel={item}
        currentUserId={currentUserId}
        nameOf={nameOf}
        selected={selectedChannelId === item.id}
        onSelect={onSelectChannel}
        fontScaleKey={fontScaleKey}
      />
    ),
    [currentUserId, nameOf, selectedChannelId, onSelectChannel, fontScaleKey],
  );

  const keyExtractor = useCallback((item: ChannelSummary) => item.id, []);

  const renderSeparator = useCallback(
    () => <View style={styles.separator} />,
    [styles.separator],
  );

  const extraData = useMemo(
    () => ({ selectedChannelId, fontScaleKey }),
    [selectedChannelId, fontScaleKey],
  );

  const defaultEmpty = useMemo(
    () => (
      <View testID="channel-list-empty" style={styles.center}>
        <Text style={styles.statusText}>{strings.NO_CHANNELS}</Text>
      </View>
    ),
    [styles.center, styles.statusText, strings.NO_CHANNELS],
  );

  const listFooter = useMemo(() => {
    if (loadingMore) {
      return (
        <View testID="channel-list-loading-more" style={styles.footer}>
          <ActivityIndicator size="small" color={theme.palette.primary} />
        </View>
      );
    }
    if (error && channels.length > 0) {
      const unauthorized = error instanceof AuthError;
      return (
        <View
          testID="channel-list-inline-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={styles.footer}
        >
          <Text style={[styles.statusText, unauthorized && styles.errorText]}>
            {unauthorized
              ? strings.CONNECTION_UNAUTHORIZED
              : strings.CHANNELS_UNAVAILABLE}
          </Text>
          {!unauthorized && (
            <Pressable
              testID="channel-list-inline-retry"
              accessibilityRole="button"
              onPress={handleInlineRetry}
              style={styles.retryButton}
            >
              <Text style={styles.retryText}>{strings.RETRY}</Text>
            </Pressable>
          )}
        </View>
      );
    }
    return null;
  }, [
    loadingMore,
    error,
    channels.length,
    styles.footer,
    styles.statusText,
    styles.errorText,
    styles.retryButton,
    styles.retryText,
    theme.palette.primary,
    strings.CONNECTION_UNAUTHORIZED,
    strings.CHANNELS_UNAVAILABLE,
    strings.RETRY,
    handleInlineRetry,
  ]);

  if (loading && channels.length === 0 && !refreshing) {
    return (
      <View testID="channel-list-loading" style={[styles.center, style]}>
        <ActivityIndicator size="small" color={theme.palette.primary} />
        <Text style={[styles.statusText, styles.loadingLabel]}>
          {strings.LOADING}
        </Text>
      </View>
    );
  }

  if (error && channels.length === 0) {
    const unauthorized = error instanceof AuthError;
    return (
      <View
        testID="channel-list-error"
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.center, style]}
      >
        <Text style={[styles.statusText, unauthorized && styles.errorText]}>
          {unauthorized
            ? strings.CONNECTION_UNAUTHORIZED
            : strings.CHANNELS_UNAVAILABLE}
        </Text>
        {!unauthorized && (
          <Pressable
            testID="channel-list-retry"
            accessibilityRole="button"
            onPress={handleRetry}
            style={styles.retryButton}
          >
            <Text style={styles.retryText}>{strings.RETRY}</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <View testID={testID} style={[styles.container, style]}>
      <FlatList
        data={channels}
        extraData={extraData}
        keyExtractor={keyExtractor}
        renderItem={renderItem ?? defaultRenderItem}
        ItemSeparatorComponent={renderSeparator}
        ListHeaderComponent={ListHeaderComponent}
        ListEmptyComponent={ListEmptyComponent ?? defaultEmpty}
        ListFooterComponent={listFooter}
        contentContainerStyle={
          channels.length === 0
            ? [styles.emptyContent, contentContainerStyle]
            : contentContainerStyle
        }
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.4}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={theme.palette.primary}
            colors={[theme.palette.primary]}
          />
        }
      />
    </View>
  );
}

interface ChannelRowProps {
  channel: ChannelSummary;
  currentUserId: string;
  nameOf: UserNameLookup;
  selected: boolean;
  onSelect?: (channel: ChannelSummary) => void;
  fontScaleKey: number;
}

function ChannelRow({
  channel,
  currentUserId,
  nameOf,
  selected,
  onSelect,
  fontScaleKey,
}: ChannelRowProps) {
  const styles = makeStyles(useTheme());
  const strings = useLocalization();
  const peer = resolvePeer(channel, currentUserId);
  const title = resolveChannelTitle(
    channel,
    currentUserId,
    nameOf,
    strings.HEADER_TITLE(channel) || undefined,
  );
  const visibleLastMessage =
    channel.lastMessage && isVisibleTo(channel.lastMessage, currentUserId)
      ? channel.lastMessage
      : undefined;
  const preview = resolveLastMessagePreview(visibleLastMessage, strings);
  const timestamp = formatChannelTimestamp(
    visibleLastMessage?.createdAt ?? channel.lastActivityAt,
    strings,
  );
  const badgeText = formatChannelUnreadBadge(
    channel.unreadCount,
    channel.unreadCountCapped,
  );
  const hasUnread = badgeText !== null;
  const unreadCapped =
    channel.unreadCountCapped || channel.unreadCount > CHANNEL_UNREAD_CAP;
  const unreadLabel = hasUnread
    ? strings.UNREAD_MESSAGES(
        unreadCapped ? CHANNEL_UNREAD_CAP : channel.unreadCount,
        unreadCapped,
      )
    : "";
  const accessibilityLabel = [title, preview, timestamp, unreadLabel]
    .filter(Boolean)
    .join(", ");

  const handlePress = useCallback(() => {
    onSelect?.(channel);
  }, [onSelect, channel]);

  return (
    <Pressable
      key={`ch-${channel.id}-${fontScaleKey}`}
      testID={`channel-row-${channel.id}`}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      onPress={handlePress}
      style={({ pressed }) => [
        styles.row,
        selected && styles.rowSelected,
        pressed && styles.rowPressed,
      ]}
    >
      <Avatar
        name={title}
        url={peer?.profileUrl}
        size={44}
        isAgent={Boolean(peer?.isAgent && channel.participantCount <= 2)}
      />
      <View style={styles.rowBody}>
        <View style={styles.topLine}>
          <Text
            testID={`channel-title-${channel.id}`}
            style={[styles.title, hasUnread && styles.titleUnread]}
            numberOfLines={1}
          >
            {title}
          </Text>
          {timestamp !== "" && (
            <Text
              testID={`channel-time-${channel.id}`}
              style={styles.timestamp}
              numberOfLines={1}
            >
              {timestamp}
            </Text>
          )}
        </View>
        <View style={styles.bottomLine}>
          <Text
            testID={`channel-preview-${channel.id}`}
            style={[styles.preview, hasUnread && styles.previewUnread]}
            numberOfLines={1}
          >
            {preview}
          </Text>
          {hasUnread && (
            <View testID="channel-unread-badge" style={styles.unreadBadge}>
              <Text
                maxFontSizeMultiplier={1.2}
                numberOfLines={1}
                style={styles.unreadBadgeText}
              >
                {badgeText}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) => {
  const sm = theme.spacing?.sm ?? 8;
  const md = theme.spacing?.md ?? 12;
  const lg = theme.spacing?.lg ?? 16;
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.palette.background,
    },
    emptyContent: {
      flexGrow: 1,
    },
    center: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      padding: lg,
      backgroundColor: theme.palette.background,
    },
    statusText: {
      textAlign: "center",
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    loadingLabel: {
      marginTop: sm,
    },
    errorText: {
      color: theme.palette.error,
    },
    retryButton: {
      marginTop: sm,
      minHeight: 48,
      minWidth: 48,
      paddingHorizontal: lg,
      justifyContent: "center",
      alignItems: "center",
    },
    retryText: {
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      color: theme.palette.primary,
    },
    footer: {
      paddingVertical: lg,
      alignItems: "center",
      justifyContent: "center",
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 60,
      paddingHorizontal: lg,
      paddingVertical: md,
      backgroundColor: theme.palette.surface,
      borderStartWidth: 3,
      borderStartColor: theme.palette.surface,
    },
    rowSelected: {
      backgroundColor: theme.palette.bubbleIncoming,
      borderStartColor: theme.palette.primary,
    },
    rowPressed: {
      backgroundColor: theme.palette.bubbleIncoming,
    },
    rowBody: {
      flex: 1,
      marginStart: md,
    },
    topLine: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: sm,
    },
    bottomLine: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginTop: theme.spacing?.xs ?? 4,
      gap: sm,
    },
    title: {
      flex: 1,
      fontSize: theme.typography.fontSize.large,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      color: theme.palette.text,
    },
    titleUnread: {
      fontWeight: "600",
    },
    timestamp: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    preview: {
      flex: 1,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    previewUnread: {
      color: theme.palette.text,
      fontWeight: "500",
    },
    unreadBadge: {
      minWidth: 22,
      height: 22,
      paddingHorizontal: 6,
      borderRadius: theme.radius?.pill ?? 24,
      backgroundColor: theme.palette.bubbleOutgoing,
      alignItems: "center",
      justifyContent: "center",
    },
    unreadBadgeText: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      color: theme.palette.bubbleOutgoingText,
    },
    separator: {
      height: 1,
      backgroundColor: theme.palette.border,
      marginStart: 75,
    },
  });
});
