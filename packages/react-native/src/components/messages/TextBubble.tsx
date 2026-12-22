import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useFontScaleKey } from "../../theme/use-font-scale";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import React from "react";
import { Platform, View, Text, StyleSheet } from "react-native";
import type { Message } from "@kithwire/chat-core";
import { isRtlParagraph } from "./rtl";

interface Props {
  message: Message;
  isOwn: boolean;
}

export function TextBubble({ message, isOwn }: Props) {
  const styles = makeStyles(useTheme());
  const fontScaleKey = useFontScaleKey();
  const rtl = isRtlParagraph(message.content);
  return (
    <View
      testID="text-bubble"
      style={[styles.container, isOwn ? styles.outgoing : styles.incoming]}
    >
      <Text
        key={`tb-${fontScaleKey}`}
        selectable={Platform.OS === "ios"}
        style={[
          isOwn ? styles.textOutgoing : styles.textIncoming,
          rtl && styles.rtlText,
        ]}
      >
        {message.content}
      </Text>
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) => {
  const bodySize = theme.typography.fontSize.large;
  const lineHeight = Math.round(bodySize * 1.45);
  return StyleSheet.create({
    container: {
      paddingHorizontal: theme.spacing?.md ?? 12,
      paddingVertical: 10,
      borderRadius: theme.radius?.bubble ?? 24,
      maxWidth: "84%",
    },
    outgoing: {
      backgroundColor: theme.palette.bubbleOutgoing,
      alignSelf: "flex-end",
    },
    incoming: {
      backgroundColor: theme.palette.bubbleIncoming,
      alignSelf: "flex-start",
    },
    textOutgoing: {
      color: theme.palette.bubbleOutgoingText,
      fontFamily: theme.typography.fontFamily,
      fontSize: bodySize,
      lineHeight,
    },
    textIncoming: {
      color: theme.palette.text,
      fontFamily: theme.typography.fontFamily,
      fontSize: bodySize,
      lineHeight,
    },
    rtlText: {
      writingDirection: "rtl",
      textAlign: "right",
    },
  });
});
