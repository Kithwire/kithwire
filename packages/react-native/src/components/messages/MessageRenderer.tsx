import { useLocalization } from "../../localization/provider";
import { SENDING_STATUS_TEXT } from "../../localization/sending-status";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useFontScaleKey } from "../../theme/use-font-scale";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import React, { memo, type ComponentType } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import {
  carriedSenderName,
  getMessageType,
  isEdited,
  isStreamPlaceholder,
  isVisibleTo,
  type Message,
  type ResolvedMessageType,
} from "@kithwire/chat-core";
import { TextBubble } from "./TextBubble";
import { FileBubble, ImageBubble, VideoBubble } from "./FileBubble";
import { SystemMessage } from "./SystemMessage";
import { CustomCardBubble } from "./CustomCardBubble";
import { AgentBadge } from "../AgentBadge";
import { Avatar } from "../Avatar";
import { MessageStatus } from "./MessageStatus";
import { UnknownMessage } from "./UnknownMessage";
import { AgentStreamExtras } from "./AgentStreamExtras";
import { useOptionalKithwireChatContext } from "../../providers/ChatProvider";
import { useUserNames } from "../../hooks/useUserNames";

interface Props {
  message: Message;
  isOwn: boolean;
  groupWithPrev: boolean;
  groupWithNext: boolean;
  /** Whether the sender is an Agent participant; only then are agent extras shown. */
  senderIsAgent?: boolean;
  /** Resolved parent message when `message.parentId` is present in the timeline. */
  parentMessage?: Message;
  /** An own message another participant has read. */
  isRead?: boolean;
  /** Offers to send a failed own message again. */
  onResend?: (clientMsgId: string) => void;
}

const BODY: Record<
  ResolvedMessageType,
  ComponentType<{ message: Message; isOwn: boolean; senderIsAgent: boolean }>
> = {
  text: TextBubble,
  file: FileBubble,
  "file.image": ImageBubble,
  "file.video": VideoBubble,
  system: SystemMessage,
  custom: CustomCardBubble,
  unknown: UnknownMessage,
};

/** A Stream that has only produced reasoning or activity has no text bubble yet. */
const awaitsFirstText = (message: Message) =>
  message.content === "" && isStreamPlaceholder(message);

export const MessageRenderer = memo(function MessageRenderer({
  message,
  isOwn,
  groupWithPrev,
  groupWithNext,
  senderIsAgent = false,
  parentMessage,
  isRead = false,
  onResend,
}: Props) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const fontScaleKey = useFontScaleKey();
  const ctx = useOptionalKithwireChatContext();
  const nameOf = useUserNames();
  // visible_to is a rendering hint: users outside the list see nothing.
  if (!isVisibleTo(message, ctx?.currentUserId)) return null;
  if (message.isDeleted)
    return (
      <SystemMessage
        message={{ ...message, content: strings.MESSAGE_DELETED }}
      />
    );
  const resolvedType = getMessageType(message);
  const Body = BODY[resolvedType];
  // System messages have no sender name, avatar, or status and span the row.
  const isSystem = resolvedType === "system";
  // A name, or the localized stand-in: the sender's id is never shown.
  const name =
    nameOf(message.senderId, carriedSenderName(message)) ??
    strings.UNKNOWN_USER;
  const failed = isOwn && message.sendingStatus === "failed";
  const showReplyQuote = !isSystem && message.parentId !== undefined;
  const parentName = parentMessage
    ? (nameOf(parentMessage.senderId, carriedSenderName(parentMessage)) ??
      strings.UNKNOWN_USER)
    : undefined;
  const parentSnippet = parentMessage
    ? parentMessage.isDeleted
      ? strings.MESSAGE_DELETED
      : parentMessage.content.trim() || strings.ATTACHMENT
    : undefined;
  // Non-interactive text rows group sender, body, and status into one
  // screen-reader / keyboard stop so timestamps do not fragment traversal.
  const hasAgentExtras =
    senderIsAgent &&
    Boolean(
      message.metadata?.reasoning ||
        message.metadata?.activity ||
        message.metadata?.stream,
    );
  const groupRowForA11y =
    !isSystem && resolvedType === "text" && !failed && !hasAgentExtras;
  const date = new Date(message.createdAt);
  const timeText = Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const rowA11yLabel = groupRowForA11y
    ? [
        isOwn ? strings.YOU : name,
        senderIsAgent ? strings.AGENT_BADGE : "",
        message.content,
        isEdited(message) ? strings.EDITED : "",
        timeText,
        isOwn
          ? isRead
            ? strings.READ
            : strings[SENDING_STATUS_TEXT[message.sendingStatus]]
          : "",
      ]
        .filter(Boolean)
        .join(", ")
    : undefined;

  return (
    <View
      key={`mr-${fontScaleKey}`}
      testID={`message-${resolvedType}`}
      accessible={groupRowForA11y ? true : undefined}
      accessibilityLabel={rowA11yLabel}
      style={[
        styles.container,
        isSystem ? styles.system : isOwn ? styles.own : styles.other,
        !groupWithNext && styles.spaced,
      ]}
    >
      {!groupWithPrev && !isOwn && !isSystem && (
        <View style={styles.senderRow}>
          <Text testID="sender-name" style={styles.senderName}>
            {name}
          </Text>
          {senderIsAgent && <AgentBadge />}
        </View>
      )}
      {showReplyQuote && (
        <View testID="reply-quote" style={styles.replyQuote}>
          <Text style={styles.replyAuthor} numberOfLines={1}>
            {parentName
              ? `${strings.REPLY_TO}: ${parentName}`
              : strings.REPLY_TO}
          </Text>
          {parentSnippet !== undefined && (
            <Text style={styles.replySnippet} numberOfLines={1}>
              {parentSnippet}
            </Text>
          )}
        </View>
      )}
      <AgentStreamExtras message={message} senderIsAgent={senderIsAgent} />
      {!awaitsFirstText(message) && (
        <Body message={message} isOwn={isOwn} senderIsAgent={senderIsAgent} />
      )}
      {!isSystem && groupWithNext && isEdited(message) && (
        <Text style={styles.senderName}>{strings.EDITED}</Text>
      )}
      {!isSystem && (!groupWithNext || failed) && (
        <MessageStatus message={message} isOwn={isOwn} isRead={isRead} />
      )}
      {!isSystem && failed && onResend && (
        <Pressable
          testID="message-retry"
          accessibilityRole="button"
          onPress={() => onResend(message.clientMsgId)}
          style={styles.retry}
        >
          <Text style={styles.retryText}>{strings.RETRY}</Text>
        </Pressable>
      )}
      {!isOwn && !groupWithNext && !isSystem && (
        <View style={styles.avatar}>
          <Avatar
            name={name}
            url={message.sender?.profileUrl}
            isAgent={senderIsAgent}
          />
        </View>
      )}
    </View>
  );
});

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      paddingHorizontal: theme.spacing?.lg ?? 16,
      marginBottom: theme.spacing?.groupIn ?? 4,
    },
    avatar: { position: "absolute", start: theme.spacing?.sm ?? 8, bottom: 20 },
    own: { alignItems: "flex-end" },
    other: { alignItems: "flex-start", paddingStart: 48 },
    system: { alignItems: "stretch" },
    spaced: { marginBottom: theme.spacing?.groupBetween ?? 16 },
    senderRow: {
      flexDirection: "row",
      alignItems: "center",
      marginBottom: theme.spacing?.xs ?? 4,
    },
    replyQuote: {
      marginBottom: theme.spacing?.xs ?? 4,
      paddingHorizontal: theme.spacing?.sm ?? 8,
      paddingVertical: theme.spacing?.xs ?? 4,
      borderStartWidth: 3,
      borderStartColor: theme.palette.primary,
      borderWidth: 1,
      borderColor: theme.palette.border,
      borderRadius: theme.radius?.control ?? 12,
      backgroundColor: theme.palette.surface,
      maxWidth: "84%",
    },
    replyAuthor: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      color: theme.palette.primary,
    },
    replySnippet: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    retry: {
      minHeight: 48,
      minWidth: 48,
      justifyContent: "center",
      alignItems: "center",
    },
    retryText: {
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      color: theme.palette.primary,
    },
    senderName: {
      fontWeight: "600",
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
  }),
);
