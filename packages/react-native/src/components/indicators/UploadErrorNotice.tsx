import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useLocalization } from "../../localization/provider";
import { useTheme } from "../../providers/ThemeProvider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import type { ChatTheme } from "../../theme/types";

/** Inline recovery keeps the conversation and unsent text visible. */
export function UploadErrorNotice({
  error,
  onRetry,
  onDismiss,
}: {
  error: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const styles = makeStyles(useTheme());
  const strings = useLocalization();
  return (
    <View style={styles.row}>
      <Text
        testID="upload-error"
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={styles.error}
      >
        {error}
      </Text>
      {onRetry && (
        <Pressable
          testID="upload-retry"
          accessibilityRole="button"
          onPress={onRetry}
          style={styles.action}
        >
          <Text style={styles.label}>{strings.RETRY}</Text>
        </Pressable>
      )}
      {onDismiss && (
        <Pressable
          testID="upload-dismiss"
          accessibilityRole="button"
          onPress={onDismiss}
          style={styles.action}
        >
          <Text style={styles.label}>{strings.CLOSE}</Text>
        </Pressable>
      )}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    row: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      paddingHorizontal: theme.spacing?.md ?? 12,
      backgroundColor: theme.palette.surface,
    },
    error: {
      flexGrow: 1,
      flexShrink: 1,
      paddingVertical: 6,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.error,
    },
    action: {
      minHeight: 48,
      minWidth: 48,
      paddingHorizontal: 8,
      alignItems: "center",
      justifyContent: "center",
    },
    label: {
      color: theme.palette.primary,
      fontFamily: theme.typography.fontFamily,
      fontSize: theme.typography.fontSize.medium,
      fontWeight: "600",
    },
  }),
);
