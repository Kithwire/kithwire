import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { useTheme } from "../../providers/ThemeProvider";
import { useLocalization } from "../../localization/provider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import type { ChatTheme } from "../../theme/types";

interface Props {
  reasoning: string;
  /** Live Stream: shows the streaming affordance next to the label. */
  streaming?: boolean;
}

/** Collapsible reasoning panel; collapsed by default. Override via CardRegistry key `agent.reasoning`. */
export function ReasoningPanel({ reasoning, streaming = false }: Props) {
  const styles = makeStyles(useTheme());
  const strings = useLocalization();
  const [expanded, setExpanded] = useState(false);

  return (
    <View testID="reasoning-panel" style={styles.container}>
      <Pressable
        testID="reasoning-toggle"
        onPress={() => setExpanded((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={`${strings.REASONING_LABEL}${streaming ? " …" : ""}`}
        accessibilityState={{ expanded }}
        style={styles.header}
      >
        <Text style={styles.label}>
          {`${expanded ? "▾" : "▸"} ${strings.REASONING_LABEL}${streaming ? " …" : ""}`}
        </Text>
      </Pressable>
      {expanded && (
        <Text testID="reasoning-body" style={styles.body}>
          {reasoning}
        </Text>
      )}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      borderWidth: 0,
      borderColor: theme.palette.border,
      backgroundColor: "transparent",
      borderRadius: theme.radius?.md ?? 8,
      marginTop: theme.spacing?.xs ?? 4,
      width: 300,
      maxWidth: "100%",
    },
    header: {
      paddingHorizontal: theme.spacing?.md ?? 12,
      paddingVertical: theme.spacing?.md ?? 12,
      minHeight: 48,
      justifyContent: "center",
    },
    label: {
      fontWeight: "600",
      color: theme.palette.textMuted,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
    },
    body: {
      paddingHorizontal: theme.spacing?.md ?? 12,
      paddingBottom: theme.spacing?.md ?? 12,
      color: theme.palette.textMuted,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
    },
  }),
);
