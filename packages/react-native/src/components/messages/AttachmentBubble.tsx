import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Message } from "@kithwire/chat-core";
import { useLocalization } from "../../localization/provider";
import { useTheme } from "../../providers/ThemeProvider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import type { ChatTheme } from "../../theme/types";
import { AttachmentTile } from "./attachments/AttachmentTile";

/** A file message: its caption (unless it only repeats a file name) and one tile per attachment. */
export function AttachmentBubble({ message }: { message: Message }) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const attachments = message.attachments ?? [];
  const caption =
    message.content && !attachments.some((a) => a.fileName === message.content);
  return (
    <View style={styles.container}>
      {caption && <Text style={styles.caption}>{message.content}</Text>}
      {attachments.length === 0 && (
        <Text style={styles.unavailable}>{strings.FILE_UNAVAILABLE}</Text>
      )}
      {attachments.map((a, index) => (
        // A message's attachments never reorder; the storage key alone may
        // be missing or repeated in broken rows.
        <AttachmentTile
          key={`${index}:${a.storageKey}`}
          attachment={a}
          message={message}
        />
      ))}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      width: 300,
      maxWidth: "100%",
      gap: theme.spacing?.sm ?? 8,
    },
    caption: {
      color: theme.palette.text,
      fontSize: theme.typography.fontSize.large,
      fontFamily: theme.typography.fontFamily,
    },
    unavailable: {
      color: theme.palette.textMuted,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
    },
  }),
);
