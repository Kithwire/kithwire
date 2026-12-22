import { useLocalization } from "../../localization/provider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useFontScaleKey } from "../../theme/use-font-scale";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import {
  View,
  Text,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  type LayoutChangeEvent,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewToken,
} from "react-native";
import {
  buildTimeline,
  type Message,
  type TimelineItem,
} from "@kithwire/chat-core";
import type { ChatMessageListProps } from "../types";
import { MessageErrorBoundary } from "../../components/messages/MessageErrorBoundary";
import { MessageRenderer } from "../../components/messages/MessageRenderer";
import { MessageDateSeparator } from "../../components/separators/MessageDateSeparator";

const NEAR_BOTTOM_THRESHOLD = 50;
const INITIAL_NUM_TO_RENDER = 50;
// Index 0 is often a movable day separator whose key stays the same when older
// same-day messages prepend above it; anchor on the first visible message row.
const MAINTAIN_VISIBLE = { minIndexForVisible: 1 };

function CustomMessageRow({
  renderMessage,
  props,
}: {
  renderMessage: NonNullable<ChatMessageListProps["renderMessage"]>;
  props: Parameters<NonNullable<ChatMessageListProps["renderMessage"]>>[0];
}) {
  return <>{renderMessage(props)}</>;
}

export function DefaultMessageList({
  messages,
  loading,
  onLoadMore,
  renderMessage,
  enableMessageGrouping = true,
  currentUserId,
  agentIds,
  error,
  onRetry,
  readUpTo = 0,
  onResend,
  hasMore = true,
  onViewableMessagesChange,
}: ChatMessageListProps) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const fontScaleKey = useFontScaleKey();
  const listRef = useRef<FlatList<TimelineItem>>(null);
  const nearBottomRef = useRef(true);
  const isDraggingRef = useRef(false);
  const isMomentumRef = useRef(false);
  const userScrollRef = useRef(false);
  const hasReachedInitialEndRef = useRef(false);
  const contentHeightRef = useRef(0);
  const layoutHeightRef = useRef(0);
  const settleFrameRef = useRef<number | null>(null);
  const lastChannelIdRef = useRef<string | undefined>(undefined);
  const lastItemKeyRef = useRef<string | undefined>(undefined);
  const items = useMemo(
    () =>
      buildTimeline(messages, {
        currentUserId,
        agentIds,
        grouping: enableMessageGrouping,
      }),
    [messages, enableMessageGrouping, currentUserId, agentIds],
  );
  const currentChannelId = messages[0]?.channelId;
  const lastItemKey =
    items.length > 0 ? items[items.length - 1]?.key : undefined;

  const scrollToBottom = useCallback((animated: boolean) => {
    if (isDraggingRef.current || isMomentumRef.current) return;
    userScrollRef.current = false;
    const contentHeight = contentHeightRef.current;
    const layoutHeight = layoutHeightRef.current;
    if (contentHeight <= 0 || layoutHeight <= 0) return;
    const targetOffset = Math.max(0, contentHeight - layoutHeight);
    if (targetOffset <= 0) {
      hasReachedInitialEndRef.current = true;
      return;
    }
    // Use scrollToOffset directly with native contentHeight - layoutHeight:
    // FlatList.scrollToEnd relies on VirtualizedList._listMetrics estimates
    // that are still 0 before initial cell onLayout callbacks fire.
    const list = listRef.current;
    if (list?.scrollToOffset) {
      list.scrollToOffset({ offset: targetOffset, animated });
    } else {
      list?.scrollToEnd?.({ animated });
    }
  }, []);

  // UIKit can clamp the layout scroll to the old viewport during the
  // keyboard animation; Android can also clamp scrollToOffset to the prior
  // frame's contentHeight when opening a cached multi-batch channel.
  useEffect(() => {
    const cleanFrame = () => {
      if (
        settleFrameRef.current !== null &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(settleFrameRef.current);
        settleFrameRef.current = null;
      }
    };
    if (Platform.OS !== "ios") return cleanFrame;
    const shown = Keyboard.addListener("keyboardDidShow", () => {
      if (
        nearBottomRef.current &&
        !isDraggingRef.current &&
        !isMomentumRef.current
      ) {
        scrollToBottom(false);
      }
    });
    return () => {
      shown.remove();
      cleanFrame();
    };
  }, [scrollToBottom]);

  const scheduleAndroidSettle = useCallback(() => {
    if (
      Platform.OS !== "android" ||
      typeof requestAnimationFrame !== "function" ||
      settleFrameRef.current !== null
    ) {
      return;
    }
    settleFrameRef.current = requestAnimationFrame(() => {
      settleFrameRef.current = null;
      if (
        nearBottomRef.current &&
        !isDraggingRef.current &&
        !isMomentumRef.current
      ) {
        scrollToBottom(false);
      }
    });
  }, [scrollToBottom]);

  useLayoutEffect(() => {
    lastItemKeyRef.current = lastItemKey;
  }, [lastItemKey]);

  useLayoutEffect(() => {
    if (loading) {
      nearBottomRef.current = true;
      hasReachedInitialEndRef.current = false;
      isDraggingRef.current = false;
      isMomentumRef.current = false;
      userScrollRef.current = false;
      contentHeightRef.current = 0;
      layoutHeightRef.current = 0;
      return;
    }
    const switchedChannel =
      currentChannelId !== undefined &&
      lastChannelIdRef.current !== undefined &&
      currentChannelId !== lastChannelIdRef.current;
    if (currentChannelId !== undefined) {
      lastChannelIdRef.current = currentChannelId;
    }
    if (switchedChannel) {
      nearBottomRef.current = true;
      hasReachedInitialEndRef.current = false;
      isDraggingRef.current = false;
      isMomentumRef.current = false;
      scrollToBottom(false);
    }
  }, [loading, currentChannelId, scrollToBottom]);

  const messagesById = useMemo(() => {
    const map = new Map<number, Message>();
    for (const item of items) {
      if (item.kind === "message" && item.message.id > 0) {
        map.set(item.message.id, item.message);
      }
    }
    return map;
  }, [items]);

  const updateNearBottom = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, layoutMeasurement, contentSize } =
        event.nativeEvent;
      nearBottomRef.current =
        contentOffset.y + layoutMeasurement.height >=
        contentSize.height - NEAR_BOTTOM_THRESHOLD;
    },
    [],
  );

  const handleScrollBeginDrag = useCallback(() => {
    userScrollRef.current = true;
    isDraggingRef.current = true;
  }, []);

  const handleScrollEndDrag = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      updateNearBottom(event);
      isDraggingRef.current = false;
    },
    [updateNearBottom],
  );

  const handleMomentumScrollBegin = useCallback(() => {
    // Animated scrollToOffset also emits momentum events on native.
    isMomentumRef.current = userScrollRef.current;
  }, []);

  const handleMomentumScrollEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (userScrollRef.current) {
        updateNearBottom(event);
        userScrollRef.current = false;
      } else if (nearBottomRef.current) {
        // A newer row may have arrived before the previous animation settled.
        const end = contentHeightRef.current - layoutHeightRef.current;
        if (end - event.nativeEvent.contentOffset.y > 1) scrollToBottom(false);
      }
      isMomentumRef.current = false;
    },
    [scrollToBottom, updateNearBottom],
  );

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      // Ignore programmatic scrollToOffset and VirtualizedList batch-growth scroll
      // events so initial opening of long channels always reaches the newest row.
      if (isDraggingRef.current || isMomentumRef.current) {
        updateNearBottom(event);
      }
    },
    [updateNearBottom],
  );

  const handleContentSizeChange = useCallback(
    (_width: number, height: number) => {
      contentHeightRef.current = height;
      if (!nearBottomRef.current || height <= 0) return;
      scrollToBottom(hasReachedInitialEndRef.current);
      scheduleAndroidSettle();
    },
    [scrollToBottom, scheduleAndroidSettle],
  );

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const height = event.nativeEvent.layout.height;
      layoutHeightRef.current = height;
      if (!nearBottomRef.current || height <= 0) return;
      scrollToBottom(false);
      scheduleAndroidSettle();
    },
    [scrollToBottom, scheduleAndroidSettle],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<TimelineItem>) => {
      if (item.kind === "separator") {
        return <MessageDateSeparator date={item.date} />;
      }
      const isRead =
        item.isOwn && item.message.id > 0 && item.message.id <= readUpTo;
      if (renderMessage) {
        return (
          <MessageErrorBoundary message={item.message}>
            <CustomMessageRow
              renderMessage={renderMessage}
              props={{
                message: item.message,
                isOwn: item.isOwn,
                groupWithPrev: item.groupWithPrev,
                groupWithNext: item.groupWithNext,
                senderIsAgent: item.senderIsAgent,
                isRead,
              }}
            />
          </MessageErrorBoundary>
        );
      }
      return (
        <MessageErrorBoundary message={item.message}>
          <MessageRenderer
            message={item.message}
            isOwn={item.isOwn}
            groupWithPrev={item.groupWithPrev}
            groupWithNext={item.groupWithNext}
            senderIsAgent={item.senderIsAgent}
            parentMessage={
              item.message.parentId !== undefined
                ? messagesById.get(item.message.parentId)
                : undefined
            }
            isRead={isRead}
            onResend={onResend}
          />
        </MessageErrorBoundary>
      );
    },
    [renderMessage, readUpTo, onResend, messagesById],
  );

  const handleLoadMore = useCallback(() => {
    nearBottomRef.current = false;
    onLoadMore();
  }, [onLoadMore]);

  const onViewableItemsChanged = useViewableMessages(
    onViewableMessagesChange,
    lastItemKeyRef,
    hasReachedInitialEndRef,
  );

  // Hooks above; every early return below. Returning before `useCallback`
  // changed the hook count when `loading` flipped to false and React threw
  // "Rendered more hooks than during the previous render".
  if (loading) {
    return (
      <View testID="message-list-loading" style={styles.center}>
        <Text style={styles.statusText}>{strings.LOADING}</Text>
      </View>
    );
  }

  if (items.length === 0 && error) return <LoadError onRetry={onRetry} />;

  if (items.length === 0) {
    return (
      <View testID="message-list-empty" style={styles.center}>
        <Text style={styles.statusText}>{strings.NO_MESSAGES}</Text>
        {/* A page may hold only messages this user may not see. */}
        {hasMore && (
          <Pressable
            testID="load-more"
            accessibilityRole="button"
            onPress={onLoadMore}
            style={styles.loadMore}
          >
            <Text style={styles.loadMoreText}>{strings.LOAD_MORE}</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <View testID="message-list" style={styles.container}>
      <FlatList
        key={`ml-${fontScaleKey}`}
        ref={listRef}
        data={items}
        extraData={fontScaleKey}
        renderItem={renderItem}
        keyExtractor={(item) => item.key}
        initialNumToRender={INITIAL_NUM_TO_RENDER}
        removeClippedSubviews={false}
        keyboardShouldPersistTaps="handled"
        maintainVisibleContentPosition={MAINTAIN_VISIBLE}
        onLayout={handleLayout}
        onScroll={handleScroll}
        onScrollBeginDrag={handleScrollBeginDrag}
        onScrollEndDrag={handleScrollEndDrag}
        onMomentumScrollBegin={handleMomentumScrollBegin}
        onMomentumScrollEnd={handleMomentumScrollEnd}
        scrollEventThrottle={16}
        onContentSizeChange={handleContentSizeChange}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY}
        ListHeaderComponent={
          hasMore ? (
            <Pressable
              key={`lm-${fontScaleKey}`}
              testID="load-more"
              accessibilityRole="button"
              onPress={handleLoadMore}
              style={styles.loadMore}
            >
              <Text style={styles.loadMoreText}>{strings.LOAD_MORE}</Text>
            </Pressable>
          ) : null
        }
      />
    </View>
  );
}

/** A row counts as seen once half of it is on screen. */
const VIEWABILITY = { itemVisiblePercentThreshold: 50 };

/**
 * FlatList's `onViewableItemsChanged`, which must keep one identity for the
 * list's lifetime, reporting the messages of the rows on screen.
 */
function useViewableMessages(
  report: ((messages: readonly Message[]) => void) | undefined,
  lastItemKeyRef: MutableRefObject<string | undefined>,
  hasReachedInitialEndRef: MutableRefObject<boolean>,
) {
  const latest = useRef(report);
  useEffect(() => {
    latest.current = report;
  });
  return useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<TimelineItem>[] }) => {
      const messages: Message[] = [];
      for (const token of viewableItems) {
        if (!token.isViewable) continue;
        if (
          lastItemKeyRef.current !== undefined &&
          token.item.key === lastItemKeyRef.current
        ) {
          hasReachedInitialEndRef.current = true;
        }
        if (token.item.kind !== "separator") {
          messages.push(token.item.message);
        }
      }
      latest.current?.(messages);
    },
    [lastItemKeyRef, hasReachedInitialEndRef],
  );
}

function LoadError({ onRetry }: { onRetry?: () => void }) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  return (
    <View
      testID="message-list-error"
      accessibilityRole="alert"
      style={styles.center}
    >
      <Text style={styles.statusText}>{strings.MESSAGES_UNAVAILABLE}</Text>
      {onRetry && (
        <Pressable
          testID="message-list-retry"
          accessibilityRole="button"
          onPress={onRetry}
          style={styles.loadMore}
        >
          <Text style={styles.loadMoreText}>{strings.RETRY}</Text>
        </Pressable>
      )}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.palette.background },
    center: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      backgroundColor: theme.palette.background,
    },
    statusText: {
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    loadMore: {
      alignSelf: "center",
      minHeight: 48,
      minWidth: 48,
      paddingHorizontal: theme.spacing?.lg ?? 16,
      justifyContent: "center",
      alignItems: "center",
    },
    loadMoreText: {
      color: theme.palette.primary,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
    },
  }),
);
