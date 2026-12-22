import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { useUserNames } from "../../hooks/useUserNames";
import { useLocalization } from "../../localization/provider";

interface Props {
  userIds: string[];
}

/**
 * Who is typing, by name. A user without a known name is counted, never
 * shown by id (`strings.TYPING_INDICATOR`).
 */
export function TypingIndicator({ userIds }: Props) {
  const styles = makeStyles(useTheme());
  const strings = useLocalization();
  const nameOf = useUserNames();
  if (userIds.length === 0) return null;
  const names = userIds
    .map((userId) => nameOf(userId))
    .filter((name): name is string => name !== undefined);
  return (
    <View
      testID="typing-indicator"
      accessibilityLiveRegion="polite"
      style={styles.container}
    >
      <Text style={styles.text}>
        {strings.TYPING_INDICATOR(names, userIds.length)}
      </Text>
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      backgroundColor: theme.palette.background,
      paddingHorizontal: theme.spacing?.lg ?? 16,
      paddingVertical: theme.spacing?.xs ?? 4,
    },
    text: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
      fontStyle: "italic",
    },
  }),
);
