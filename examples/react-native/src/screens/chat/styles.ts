import { useTheme } from "@kithwire/chat-react-native";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

type Theme = ReturnType<typeof useTheme>;

/** The chat screen's styles, built once per theme rather than on every render. */
export function useChatStyles() {
  const theme = useTheme();
  return useMemo(() => makeStyles(theme), [theme]);
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    ...screenStyles(theme),
    ...messageStyles(theme),
    ...bubbleStyles(theme),
    ...composerStyles(theme),
  });

/** Screen, banner and empty states. */
const screenStyles = (theme: Theme) =>
  ({
    container: {
      flex: 1,
      backgroundColor: theme.palette.background,
    },
    banner: {
      backgroundColor: theme.palette.surface,
      paddingVertical: 8,
      paddingHorizontal: 16,
    },
    bannerText: {
      color: theme.palette.error,
      fontSize: 13,
      fontWeight: "500",
      textAlign: "center",
    },
    empty: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
    },
    emptyText: {
      color: theme.palette.textMuted,
      fontSize: 14,
    },
    retry: {
      minHeight: 48,
      minWidth: 48,
      paddingHorizontal: 16,
      alignItems: "center",
      justifyContent: "center",
    },
    retryText: { color: theme.palette.primary, fontWeight: "600" },
    listContent: {
      paddingVertical: 12,
      paddingHorizontal: 12,
    },
  }) as const;

/** One message row: sender, Agent badge, meta. */
const messageStyles = (theme: Theme) =>
  ({
    messageWrap: {
      marginBottom: 4,
      maxWidth: "96%",
      alignSelf: "flex-start",
    },
    messageWrapOwn: {
      alignSelf: "flex-end",
    },
    messageSenderRow: {
      flexDirection: "row",
      alignItems: "center",
      marginBottom: 2,
      marginLeft: 12,
    },
    messageSender: {
      fontSize: 12,
      color: theme.palette.textMuted,
    },
  }) as const;

/** The bubble and its text. */
const bubbleStyles = (theme: Theme) =>
  ({
    bubble: {
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: 16,
    },
    bubbleOwn: {
      backgroundColor: theme.palette.bubbleOutgoing,
      borderBottomRightRadius: 16,
    },
    bubbleOther: {
      backgroundColor: theme.palette.bubbleIncoming,
      borderBottomLeftRadius: 16,
    },
    bubbleTextOwn: {
      color: theme.palette.bubbleOutgoingText,
      fontSize: 16,
      lineHeight: 23,
    },
    bubbleTextOther: {
      color: theme.palette.text,
      fontSize: 16,
      lineHeight: 23,
    },
    rtlText: {
      writingDirection: "rtl",
      textAlign: "right",
    },
    replyQuote: {
      marginBottom: 4,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderStartWidth: 3,
      borderStartColor: theme.palette.primary,
      borderWidth: 1,
      borderColor: theme.palette.border,
      borderRadius: 10,
      backgroundColor: theme.palette.surface,
      maxWidth: "84%",
    },
    replyAuthor: {
      fontSize: 12,
      fontWeight: "600",
      color: theme.palette.primary,
    },
    replySnippet: {
      fontSize: 12,
      color: theme.palette.textMuted,
    },
    meta: {
      fontSize: 12,
      color: theme.palette.textMuted,
      marginTop: 2,
      marginLeft: 12,
    },
    metaOwn: { alignSelf: "flex-end", marginRight: 12 },
    metaIncoming: { marginLeft: 12 },
  }) as const;

/** Typing line and composer. */
const composerStyles = (theme: Theme) =>
  ({
    typingRow: {
      minHeight: 18,
      paddingHorizontal: 16,
    },
    typingText: {
      fontSize: 12,
      color: theme.palette.textMuted,
      fontStyle: "italic",
    },
    composer: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderTopWidth: 1,
      borderTopColor: theme.palette.border,
      gap: 8,
    },
    input: {
      minHeight: 48,
      maxHeight: 132,
      backgroundColor: theme.palette.bubbleIncoming,
      borderRadius: 12,
      paddingHorizontal: 16,
      paddingVertical: 10,
      fontSize: 16,
      lineHeight: 23,
      color: theme.palette.text,
    },
    inputDisabled: {
      opacity: 0.6,
      color: theme.palette.textMuted,
    },
    attachButton: {
      minHeight: 48,
      alignItems: "center",
      justifyContent: "center",
      width: 48,
      backgroundColor: "transparent",
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 12,
    },
    sendButton: {
      alignItems: "center",
      justifyContent: "center",
      width: 48,
      minHeight: 48,
      backgroundColor: theme.palette.bubbleOutgoing,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 12,
    },
    sendButtonPressed: {
      transform: [{ scale: 0.95 }],
    },
    sendButtonDisabled: {
      backgroundColor: theme.palette.border,
    },
  }) as const;
