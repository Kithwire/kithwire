import React from "react";
import { StyleSheet, Text, type StyleProp, type TextStyle } from "react-native";
import { useLocalization } from "../localization/provider";
import { useTheme } from "../providers/ThemeProvider";
import { cacheThemeStyles } from "../theme/cacheThemeStyles";
import type { ChatTheme } from "../theme/types";

/** Small text badge marking an Agent Participant; rendering only, never authorization. */
export function AgentBadge({ style }: { style?: StyleProp<TextStyle> }) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  return (
    <Text testID="agent-badge" style={[styles.badge, style]}>
      {strings.AGENT_BADGE}
    </Text>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    badge: {
      marginStart: theme.spacing?.xs ?? 4,
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderWidth: 1,
      borderColor: "transparent",
      borderRadius: theme.radius?.sm ?? 6,
      backgroundColor: theme.palette.bubbleIncoming,
      color: theme.palette.textMuted,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      textTransform: "uppercase",
    },
  }),
);
