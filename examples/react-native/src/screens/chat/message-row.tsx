import React from "react";
import { Pressable, Text, View } from "react-native";
import {
  AgentBadge,
  AgentStreamExtras,
  AttachmentBubble,
  Avatar,
  CustomCardBubble,
  MessageStatus,
  isRtlParagraph,
  isStreamPlaceholder,
  useFontScaleKey,
  useLocalization,
  useUserNames,
} from "@kithwire/chat-react-native";
import { carriedSenderName, isEdited, type Message } from "@kithwire/chat-core";
import { useChatStyles } from "./styles";

export interface MessageRowProps {
  message: Message;
  onResend: (clientMsgId: string) => void;
  isOwn: boolean;
  isRead: boolean;
  showSender: boolean;
  groupEnd: boolean;
  isAgent: boolean;
  parentMessage?: Message;
}

export function MessageRow(props: MessageRowProps) {
  const { message, isOwn, showSender, groupEnd, isAgent, parentMessage } =
    props;
  const styles = useChatStyles();
  const strings = useLocalization();
  const fontScaleKey = useFontScaleKey();
  const nameOf = useUserNames();
  const senderName =
    nameOf(message.senderId, carriedSenderName(message)) ?? "Someone";
  const rich = message.type === "custom" || message.type === "file";
  const failed =
    isOwn && message.sendingStatus === "failed" && !message.isDeleted;
  const hasAgentExtras =
    isAgent &&
    Boolean(
      message.metadata?.reasoning ||
        message.metadata?.activity ||
        message.metadata?.stream,
    );
  const groupRowForA11y = !rich && !failed && !hasAgentExtras;
  const date = new Date(message.createdAt);
  const timeText = Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const rowA11yLabel = groupRowForA11y
    ? [
        isOwn ? strings.YOU : senderName,
        isAgent ? strings.AGENT_BADGE : "",
        message.isDeleted ? strings.MESSAGE_DELETED : message.content,
        isEdited(message) ? strings.EDITED : "",
        timeText,
        isOwn
          ? props.isRead
            ? strings.READ
            : message.sendingStatus === "failed"
              ? strings.FAILED
              : message.sendingStatus === "pending"
                ? strings.SENDING
                : strings.SENT
          : "",
      ]
        .filter(Boolean)
        .join(", ")
    : undefined;
  const parentName = parentMessage
    ? (nameOf(parentMessage.senderId, carriedSenderName(parentMessage)) ??
      strings.UNKNOWN_USER)
    : undefined;
  const parentSnippet = parentMessage
    ? parentMessage.isDeleted
      ? strings.MESSAGE_DELETED
      : parentMessage.content.trim() || strings.ATTACHMENT
    : undefined;

  return (
    <View
      key={`row-${fontScaleKey}`}
      accessible={groupRowForA11y ? true : undefined}
      accessibilityLabel={rowA11yLabel}
      style={[
        styles.messageWrap,
        isOwn ? styles.messageWrapOwn : { paddingLeft: 40 },
        { marginTop: showSender ? 12 : 0 },
      ]}
    >
      {!isOwn && groupEnd && (
        <View style={{ position: "absolute", left: 0, bottom: 20 }}>
          <Avatar name={senderName} url={message.sender?.profileUrl} />
        </View>
      )}
      {!isOwn && showSender && (
        <View style={styles.messageSenderRow}>
          <Text style={styles.messageSender}>{senderName}</Text>
          {isAgent && <AgentBadge />}
        </View>
      )}
      {message.parentId !== undefined && (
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
      <View
        style={[
          styles.bubble,
          isOwn ? styles.bubbleOwn : styles.bubbleOther,
          rich && { padding: 0, backgroundColor: "transparent" },
        ]}
      >
        <BubbleContent
          message={message}
          isOwn={isOwn}
          senderIsAgent={isAgent}
        />
      </View>
      {(groupEnd || failed) && (
        <View style={isOwn ? styles.metaOwn : styles.metaIncoming}>
          <MessageStatus
            message={message}
            isOwn={isOwn}
            isRead={props.isRead}
          />
        </View>
      )}
      {failed && (message.type === "text" || message.type === "custom") && (
        <Pressable
          testID="message-retry"
          accessibilityRole="button"
          accessibilityLabel={strings.RETRY}
          onPress={() => props.onResend(message.clientMsgId)}
          style={styles.retry}
        >
          <Text style={styles.retryText}>{strings.RETRY}</Text>
        </Pressable>
      )}
    </View>
  );
}

function BubbleContent({
  message,
  isOwn,
  senderIsAgent,
}: {
  message: Message;
  isOwn: boolean;
  senderIsAgent: boolean;
}) {
  const styles = useChatStyles();
  const strings = useLocalization();
  const fontScaleKey = useFontScaleKey();
  if (message.isDeleted)
    return <Text style={styles.meta}>{strings.MESSAGE_DELETED}</Text>;
  if (message.type === "custom")
    return <CustomCardBubble message={message} senderIsAgent={senderIsAgent} />;
  if (message.type === "file") return <AttachmentBubble message={message} />;
  // Text, including live Agent Stream placeholders. `AgentStreamExtras` (the
  // SDK's own MessageRenderer part) renders the reasoning panel, activity rows
  // and "Streaming…" for Agent participants' messages and nothing otherwise.
  const streaming = isStreamPlaceholder(message);
  const rtl = isRtlParagraph(message.content);
  return (
    <View>
      {/* A Stream that has only produced reasoning/activity has no text yet. */}
      {!(streaming && message.content === "") && (
        <Text
          key={`row-txt-${fontScaleKey}`}
          style={[
            isOwn ? styles.bubbleTextOwn : styles.bubbleTextOther,
            rtl && styles.rtlText,
          ]}
        >
          {message.content}
        </Text>
      )}
      <AgentStreamExtras message={message} senderIsAgent={senderIsAgent} />
    </View>
  );
}
