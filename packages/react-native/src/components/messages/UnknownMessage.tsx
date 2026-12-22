import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import React from "react";
import { useLocalization } from "../../localization/provider";
import { View, Text, StyleSheet } from "react-native";
import type { Message } from "@kithwire/chat-core";

interface Props {
  message: Message;
}

export function UnknownMessage({ message }: Props) {
  const styles = makeStyles(useTheme());
  const strings = useLocalization();
  return (
    <View testID="unknown-message" style={styles.container}>
      <Text style={styles.text}>
        {message.content || strings.UNKNOWN_MESSAGE}
      </Text>
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      padding: theme.spacing?.sm ?? 8,
      borderRadius: theme.radius?.control ?? 12,
      borderWidth: 1,
      borderColor: theme.palette.border,
      backgroundColor: theme.palette.surface,
    },
    text: {
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
      fontStyle: "italic",
    },
  }),
);
