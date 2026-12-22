import { useLocalization } from "../../localization/provider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import React from "react";
import { Text, StyleSheet } from "react-native";
import type { SendingStatus } from "@kithwire/chat-core";
import { SENDING_STATUS_TEXT } from "../../localization/sending-status";

interface Props {
  status: SendingStatus;
}

export function ReadReceipt({ status }: Props) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const label = strings[SENDING_STATUS_TEXT[status]];
  return (
    <Text testID="read-receipt" style={styles.text}>
      {label}
    </Text>
  );
}

const makeStyles = cacheThemeStyles((theme: ReturnType<typeof useTheme>) =>
  StyleSheet.create({
    text: { fontSize: 11, color: theme.palette.textMuted },
  }),
);
