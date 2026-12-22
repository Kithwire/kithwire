import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import { useLocalization } from "../../localization/provider";
import type { ChatTheme } from "../../theme/types";
import React from "react";
import { View, Text, StyleSheet } from "react-native";

interface Props {
  date: string;
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function MessageDateSeparator({ date }: Props) {
  const styles = makeStyles(useTheme());
  const strings = useLocalization();
  const d = new Date(date);
  let label = "";
  if (!Number.isNaN(d.getTime())) {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (isSameCalendarDay(d, today)) {
      label = strings.DATE_TODAY;
    } else if (isSameCalendarDay(d, yesterday)) {
      label = strings.DATE_YESTERDAY;
    } else {
      label = d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
    }
  }
  return (
    <View testID="date-separator" style={styles.container}>
      <Text style={styles.text}>{label}</Text>
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      alignItems: "center",
      paddingVertical: theme.spacing?.md ?? 12,
    },
    text: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
  }),
);
