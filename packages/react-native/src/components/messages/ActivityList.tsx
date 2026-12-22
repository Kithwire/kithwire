import React, { useState } from "react";
import { useLocalization } from "../../localization/provider";
import { KithwireIcon } from "../icons/KithwireIcon";
import { View, Text, StyleSheet, Pressable } from "react-native";
import type {
  StreamActivityItem,
  StreamActivityStatus,
} from "@kithwire/chat-core";
import { useTheme } from "../../providers/ThemeProvider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import type { ChatTheme } from "../../theme/types";
import type { ChatStringSet } from "../../localization/types";

interface Props {
  items: StreamActivityItem[];
}

const STATUS_ICON = {
  pending: "pending",
  running: "running",
  done: "check",
  error: "error",
} as const;

function statusLabel(
  status: StreamActivityStatus,
  strings: ChatStringSet,
): string {
  switch (status) {
    case "done":
      return strings.ACTIVITY_STATUS_DONE;
    case "error":
      return strings.ACTIVITY_STATUS_ERROR;
    case "running":
      return strings.ACTIVITY_STATUS_RUNNING;
    default:
      return strings.ACTIVITY_STATUS_PENDING;
  }
}

function glyphColor(status: StreamActivityStatus, theme: ChatTheme): string {
  switch (status) {
    case "done":
      return theme.palette.success;
    case "error":
      return theme.palette.error;
    case "running":
      return theme.palette.primary;
    default:
      return theme.palette.textMuted;
  }
}

/** One row per activity item: status glyph plus label. Override via CardRegistry key `agent.activity`. */
export function ActivityList({ items }: Props) {
  const theme = useTheme();
  const styles = makeStyles(theme);
  const strings = useLocalization();
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return null;
  const allDone = items.every((item) => item.status === "done");

  return (
    <View testID="activity-list" style={styles.container}>
      {allDone && (
        <Pressable
          testID="activity-toggle"
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={styles.toggle}
        >
          <Text style={styles.toggleText}>
            {strings.ACTIVITY_COMPLETE(items.length)}
          </Text>
        </Pressable>
      )}
      {(expanded || !allDone) &&
        items.map((item, index) => (
          <View
            // An Agent may repeat an item id; position keeps keys unique.
            key={`${index}:${item.id}`}
            testID={`activity-item-${item.status}`}
            accessible
            accessibilityLabel={`${item.label}: ${statusLabel(item.status, strings)}`}
            style={styles.row}
          >
            <View style={styles.glyphWrap}>
              <KithwireIcon
                name={STATUS_ICON[item.status]}
                color={glyphColor(item.status, theme)}
                size={16}
              />
            </View>
            <Text style={styles.label}>{item.label}</Text>
          </View>
        ))}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      marginTop: theme.spacing?.xs ?? 4,
      maxWidth: "100%",
    },
    toggle: {
      minHeight: 48,
      justifyContent: "center",
    },
    toggleText: {
      color: theme.palette.textMuted,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing?.sm ?? 8,
      paddingVertical: 5,
    },
    glyphWrap: { width: 16 },
    label: {
      flexShrink: 1,
      color: theme.palette.textMuted,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
    },
  }),
);
