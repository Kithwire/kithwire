import React, { useCallback, useEffect, useMemo, useRef } from "react";
import {
  AccessibilityInfo,
  FlatList,
  KeyboardAvoidingView,
  type ListRenderItemInfo,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  MessageDateSeparator,
  isVisibleTo,
  readByOthersUpTo,
  useKithwireChatContext,
  useConnectionState,
  useLocalization,
  useMessages,
  useReadReceipts,
  useTypingIndicator,
  useUserNames,
} from "@kithwire/chat-react-native";
import {
  buildTimeline,
  type Message,
  type TimelineItem,
} from "@kithwire/chat-core";
import { composedMessage, typingLabel } from "@kithwire/example-shared";
import type { RootStackParamList } from "../navigation";
import { Composer } from "./chat/composer";
import { MessageRow } from "./chat/message-row";
import { useChatStyles } from "./chat/styles";
import { useChannelHeader } from "./chat/use-channel-header";
import { useReadMarking } from "./chat/use-read-marking";
import { useReduceMotion } from "./chat/use-reduce-motion";
import { useStickToBottom } from "./chat/use-stick-to-bottom";

type Props = NativeStackScreenProps<RootStackParamList, "Chat">;

/**
 * Full chat screen composing the SDK hooks directly, so product teams see
 * exactly what each feature needs. `<KithwireChannel>` wires all of this for
 * you: `ConnectedChatScreen` is the same conversation in one component.
 *
 *   - useMessages         — history + live messages + sendMessage
 *   - useTypingIndicator  — incoming in TypingLine, outgoing in Composer
 *   - useReadReceipts     — mark read + watch receipts from other users
 *   - useConnectionState  — reconnect banner + composer disable
 *   - useUpload           — presigned upload + file message (Composer)
 *   - useUserNames        — display names, from the provider's
 *                           `resolveUserName` and the names messages carry
 *
 * Agent Streams need no extra hook: `useMessages` folds live snapshots into
 * `messages` as placeholders, rendered by the SDK's `AgentStreamExtras`.
 */
export function ChatScreen({ route, navigation }: Props) {
  const { channelId, channelName } = route.params;
  const styles = useChatStyles();
  const { currentUserId } = useKithwireChatContext();
  const history = useMessages(channelId);
  const { messages, error, sendMessage } = history;
  const { receipts, markAsRead } = useReadReceipts(channelId);
  const connectionState = useConnectionState();
  const prevConnRef = useRef(connectionState);
  useEffect(() => {
    const prev = prevConnRef.current;
    prevConnRef.current = connectionState;
    if (prev === connectionState) return;
    if (
      connectionState === "reconnecting" ||
      connectionState === "disconnected"
    ) {
      AccessibilityInfo.announceForAccessibility?.(
        "Connection lost — attempting to reconnect…",
      );
    } else if (
      connectionState === "connected" &&
      (prev === "reconnecting" || prev === "disconnected")
    ) {
      AccessibilityInfo.announceForAccessibility?.("Reconnected");
    }
  }, [connectionState]);
  const { agentIds, header } = useChannelHeader(
    channelId,
    channelName,
    navigation.goBack,
  );

  // The provider's list still holds the previous channel's messages until
  // this channel's history arrives; never show or mark those here.
  const visibleMessages = useMemo(
    () =>
      messages.filter(
        (m) => m.channelId === channelId && isVisibleTo(m, currentUserId),
      ),
    [messages, channelId, currentUserId],
  );
  const trackedOutgoingRef = useRef<Set<string>>(new Set());
  const announcedFailedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const msg of visibleMessages) {
      if (msg.senderId !== currentUserId || !msg.clientMsgId) continue;
      if (msg.sendingStatus === "pending") {
        trackedOutgoingRef.current.add(msg.clientMsgId);
      } else if (msg.sendingStatus === "failed") {
        trackedOutgoingRef.current.add(msg.clientMsgId);
        if (!announcedFailedRef.current.has(msg.clientMsgId)) {
          announcedFailedRef.current.add(msg.clientMsgId);
          AccessibilityInfo.announceForAccessibility?.(
            "Message failed to send",
          );
        }
      } else if (
        msg.sendingStatus === "sent" &&
        msg.id > 0 &&
        trackedOutgoingRef.current.has(msg.clientMsgId)
      ) {
        trackedOutgoingRef.current.delete(msg.clientMsgId);
        announcedFailedRef.current.delete(msg.clientMsgId);
        AccessibilityInfo.announceForAccessibility?.("Message sent");
      }
    }
  }, [visibleMessages, currentUserId]);

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        {header}
        {(connectionState === "reconnecting" ||
          connectionState === "disconnected") && (
          <View
            style={styles.banner}
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
          >
            <Text style={styles.bannerText}>
              Connection lost — attempting to reconnect…
            </Text>
          </View>
        )}
        {connectionState === "unauthorized" || visibleMessages.length === 0 ? (
          <HistoryStatus
            expired={connectionState === "unauthorized"}
            history={history}
          />
        ) : (
          <MessageList
            messages={visibleMessages}
            history={history}
            currentUserId={currentUserId}
            readUpTo={readByOthersUpTo(receipts, currentUserId)}
            agentIds={agentIds}
            markAsRead={markAsRead}
          />
        )}
        <TypingLine channelId={channelId} currentUserId={currentUserId} />
        <Composer
          channelId={channelId}
          connected={
            connectionState === "connected" &&
            !(error && !visibleMessages.length)
          }
          onSend={(text) => sendMessage(composedMessage(text, currentUserId))}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

type History = ReturnType<typeof useMessages>;

function HistoryStatus({
  expired,
  history,
}: {
  expired: boolean;
  history: History;
}) {
  const styles = useChatStyles();
  const strings = useLocalization();
  const { error, loading, reload } = history;
  return (
    <View style={styles.empty}>
      {expired || error ? (
        <Text accessibilityRole="alert" style={styles.bannerText}>
          {expired
            ? strings.CONNECTION_UNAUTHORIZED
            : strings.MESSAGES_UNAVAILABLE}
        </Text>
      ) : (
        <Text style={styles.emptyText}>
          {loading ? "Loading messages…" : "No messages yet — say hi!"}
        </Text>
      )}
      {!expired && error && (
        <HistoryButton label={strings.RETRY} onPress={reload} />
      )}
    </View>
  );
}

function HistoryButton({
  label,
  onPress,
  busy = false,
}: {
  label: string;
  onPress: () => void;
  busy?: boolean;
}) {
  const styles = useChatStyles();
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: busy }}
      style={styles.retry}
      disabled={busy}
      onPress={onPress}
    >
      <Text style={styles.retryText}>{label}</Text>
    </Pressable>
  );
}

function EarlierMessages({ history }: { history: History }) {
  const strings = useLocalization();
  const { error, loadingMore, loadMore } = history;
  if (!history.hasMore) return null;
  const label = error ? strings.RETRY : strings.LOAD_MORE;
  return (
    <HistoryButton
      label={loadingMore ? strings.LOADING : label}
      onPress={loadMore}
      busy={loadingMore}
    />
  );
}

// Keep a whole history page mounted. Otherwise a prepend can put an estimated
// spacer between the new rows and the current message on iOS.
const HISTORY_PAGE_SIZE = 50;
// The first message can lose its sender label when the group extends upward.
// FlatList accounts for the header separately, even on the last page.
const MAINTAIN_VISIBLE = { minIndexForVisible: 1 };

function MessageList({
  messages,
  history,
  currentUserId,
  readUpTo,
  agentIds,
  markAsRead,
}: {
  messages: Message[];
  history: History;
  currentUserId: string;
  readUpTo: number;
  agentIds: ReadonlySet<string>;
  markAsRead: (messageId: number) => void;
}) {
  const styles = useChatStyles();
  const { fontScale } = useWindowDimensions();
  const fontScaleKey = Math.round((fontScale || 1) * 100);
  const listRef = useRef<FlatList<TimelineItem> | null>(null);
  const stickToBottom = useStickToBottom(listRef, !useReduceMotion());
  const readMarking = useReadMarking(currentUserId, markAsRead);
  const { resend } = history;
  const items = useMemo(
    () =>
      buildTimeline(messages, {
        currentUserId,
        agentIds,
        grouping: true,
      }),
    [messages, currentUserId, agentIds],
  );
  const messagesById = useMemo(() => {
    const map = new Map<number, Message>();
    for (const item of items) {
      if (item.kind === "message" && item.message.id > 0) {
        map.set(item.message.id, item.message);
      }
    }
    return map;
  }, [items]);
  const onViewableItemsChanged = useCallback(
    ({
      viewableItems,
    }: {
      viewableItems: Array<{ item: TimelineItem; isViewable: boolean | null }>;
    }) => {
      const msgTokens = viewableItems
        .filter((t) => t.item.kind === "message")
        .map((t) => ({
          ...t,
          item: (t.item as Extract<TimelineItem, { kind: "message" }>).message,
        }));
      readMarking.onViewableItemsChanged({ viewableItems: msgTokens as never });
    },
    [readMarking],
  );
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<TimelineItem>) => {
      if (item.kind === "separator") {
        return <MessageDateSeparator date={item.date} />;
      }
      const msg = item.message;
      const isOwn = item.isOwn;
      return (
        <MessageRow
          message={msg}
          onResend={resend}
          isOwn={isOwn}
          isRead={isOwn && msg.id > 0 && msg.id <= readUpTo}
          showSender={!item.groupWithPrev}
          groupEnd={!item.groupWithNext}
          isAgent={item.senderIsAgent}
          parentMessage={
            msg.parentId !== undefined
              ? messagesById.get(msg.parentId)
              : undefined
          }
        />
      );
    },
    [readUpTo, resend, messagesById],
  );
  return (
    <FlatList
      key={`chat-ml-${fontScaleKey}`}
      ref={listRef}
      data={items}
      extraData={fontScaleKey}
      keyExtractor={(item) => item.key}
      renderItem={renderItem}
      removeClippedSubviews={false}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={HISTORY_PAGE_SIZE}
      contentContainerStyle={styles.listContent}
      maintainVisibleContentPosition={MAINTAIN_VISIBLE}
      ListHeaderComponent={<EarlierMessages history={history} />}
      {...stickToBottom}
      onViewableItemsChanged={onViewableItemsChanged}
      viewabilityConfig={readMarking.viewabilityConfig}
    />
  );
}

function TypingLine({
  channelId,
  currentUserId,
}: {
  channelId: string;
  currentUserId: string;
}) {
  const styles = useChatStyles();
  const { typingUserIds } = useTypingIndicator(channelId);
  const nameOf = useUserNames();
  const label = typingLabel(
    typingUserIds,
    currentUserId,
    // A user id is not a name: never show it in its place.
    (id) => nameOf(id) ?? "Someone",
  );
  return (
    <View style={styles.typingRow}>
      {label.length > 0 && <Text style={styles.typingText}>{label}</Text>}
    </View>
  );
}
