import { useLocalization } from "../../localization/provider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import React from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import type { Message } from "@kithwire/chat-core";
import { KithwireIcon } from "../../components/icons/KithwireIcon";

interface Props {
  message: Message;
  onCancel?: () => void;
}

export function ReplyPreview({ message, onCancel }: Props) {
  const strings = useLocalization();
  const theme = useTheme();
  const styles = makeStyles(theme);
  return (
    <View testID="reply-preview" style={styles.container}>
      <Text style={styles.label} numberOfLines={1}>
        {strings.REPLYING_TO(message.content)}
      </Text>
      {onCancel && (
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          accessibilityLabel={strings.CANCEL_REPLY}
          style={styles.cancelButton}
        >
          <KithwireIcon
            name="close"
            color={theme.palette.textMuted}
            size={18}
          />
        </Pressable>
      )}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: {
      flexDirection: "row",
      alignItems: "center",
      marginHorizontal: theme.spacing?.md ?? 12,
      marginTop: theme.spacing?.sm ?? 8,
      paddingStart: theme.spacing?.md ?? 12,
      minHeight: 48,
      borderRadius: theme.radius?.control ?? 12,
      backgroundColor: theme.palette.bubbleIncoming,
    },
    label: {
      flex: 1,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    cancelButton: {
      minWidth: 48,
      minHeight: 48,
      alignItems: "center",
      justifyContent: "center",
    },
  }),
);
