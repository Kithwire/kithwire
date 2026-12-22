import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import type { Message } from "@kithwire/chat-core";

interface Props {
  message: Message;
}

export function SystemMessage({ message }: Props) {
  const styles = makeStyles(useTheme());
  return (
    <View testID="system-message" style={styles.container}>
      <Text style={styles.text}>{message.content}</Text>
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      alignItems: "center",
      paddingVertical: theme.spacing?.sm ?? 8,
    },
    text: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
  }),
);
