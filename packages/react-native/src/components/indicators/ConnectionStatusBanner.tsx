import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import { useLocalization } from "../../localization/provider";
import { announceForAccessibility } from "../../utils/a11y";
import React, { useEffect, useRef } from "react";
import { View, Text, StyleSheet } from "react-native";
import type { ConnectionState } from "@kithwire/chat-core";

interface Props {
  state: ConnectionState;
}

export function ConnectionStatusBanner({ state }: Props) {
  const theme = useTheme();
  const styles = makeStyles(theme);
  const strings = useLocalization();
  const prevStateRef = useRef<ConnectionState>(state);

  const bannerMessages: Record<
    Exclude<ConnectionState, "connected">,
    string
  > = {
    connecting: strings.CONNECTION_CONNECTING,
    reconnecting: strings.CONNECTION_RECONNECTING,
    disconnected: strings.CONNECTION_DISCONNECTED,
    unauthorized: strings.CONNECTION_UNAUTHORIZED,
  };

  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;
    if (prev === state) return;
    if (
      state === "connected" &&
      (prev === "reconnecting" || prev === "disconnected")
    ) {
      announceForAccessibility(strings.CONNECTION_RECONNECTED);
    } else if (
      state === "reconnecting" ||
      state === "disconnected" ||
      state === "unauthorized"
    ) {
      announceForAccessibility(bannerMessages[state]);
    }
  }, [state, strings, bannerMessages]);

  if (state === "connected") return null;

  // Connecting is routine; a lost connection asks for attention; a refused session is an error.
  const { palette } = theme;
  const bannerColor: Record<Exclude<ConnectionState, "connected">, string> = {
    connecting: palette.textMuted,
    reconnecting: palette.warning,
    disconnected: palette.warning,
    unauthorized: palette.error,
  };

  return (
    <View
      testID="connection-banner"
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={styles.container}
    >
      <Text style={[styles.text, { color: bannerColor[state] }]}>
        {bannerMessages[state]}
      </Text>
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ReturnType<typeof useTheme>) =>
  StyleSheet.create({
    container: {
      backgroundColor: theme.palette.surface,
      borderBottomWidth: 1,
      borderBottomColor: theme.palette.border,
      paddingVertical: theme.spacing?.sm ?? 8,
      paddingHorizontal: theme.spacing?.lg ?? 16,
      alignItems: "center",
    },
    text: {
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
    },
  }),
);
