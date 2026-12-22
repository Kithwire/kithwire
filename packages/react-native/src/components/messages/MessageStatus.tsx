import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import React from "react";
import { useLocalization } from "../../localization/provider";
import { Text, StyleSheet } from "react-native";
import { isEdited, type Message } from "@kithwire/chat-core";
import { SENDING_STATUS_TEXT } from "../../localization/sending-status";

interface Props {
  message: Message;
  isOwn?: boolean;
  /** An own message another participant has read. */
  isRead?: boolean;
}

export function MessageStatus({
  message,
  isOwn = true,
  isRead = false,
}: Props) {
  const styles = makeStyles(useTheme());
  const date = new Date(message.createdAt);
  const time = Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
  const strings = useLocalization();
  const status = isRead
    ? strings.READ
    : strings[SENDING_STATUS_TEXT[message.sendingStatus]];
  return (
    <Text
      testID="message-status"
      style={[
        styles.text,
        isOwn && message.sendingStatus === "failed" && styles.failed,
      ]}
    >
      {[time, isEdited(message) ? strings.EDITED : "", isOwn ? status : ""]
        .filter(Boolean)
        .join(" · ")}
    </Text>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    failed: { color: theme.palette.error, fontWeight: "500" },
    text: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
      marginTop: theme.spacing?.xs ?? 4,
    },
  }),
);
