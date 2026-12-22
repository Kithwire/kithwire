import React, { useEffect, useMemo, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { isHttpUrl } from "@kithwire/chat-core";
import { useTheme } from "../providers/ThemeProvider";
import { cacheThemeStyles } from "../theme/cacheThemeStyles";
import type { ChatTheme } from "../theme/types";

/** Up to two initials, surrogate-safe, skipping punctuation-only separators. */
export function avatarInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  const meaningful = parts
    .map((part) => Array.from(part).find((ch) => !/\p{P}/u.test(ch)) ?? "")
    .filter((ch) => ch.length > 0);
  const chosen =
    meaningful.length > 0
      ? meaningful.slice(0, 2)
      : parts.slice(0, 2).map((part) => Array.from(part)[0] ?? "");
  return chosen.join("").toUpperCase();
}

// Avatars are decorative: the sender name or header title next to them is
// the accessible label, so announcing the avatar too would double it.
const decorative = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

export function Avatar({
  name,
  url,
  size = 32,
  prominent = false,
  isAgent = false,
}: {
  name: string;
  url?: string;
  size?: number;
  prominent?: boolean;
  isAgent?: boolean;
}) {
  const styles = makeStyles(useTheme());
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  const sizeStyle = useMemo(
    () => ({ width: size, height: size, borderRadius: size / 2 }),
    [size],
  );

  if (isHttpUrl(url) && !failed)
    return (
      <Image
        testID="avatar-image"
        source={{ uri: url }}
        onError={() => setFailed(true)}
        {...decorative}
        style={sizeStyle}
      />
    );
  return (
    <View
      testID="avatar-initials"
      {...decorative}
      style={[
        sizeStyle,
        styles.fallback,
        isAgent && styles.agent,
        prominent && styles.prominent,
      ]}
    >
      <Text
        maxFontSizeMultiplier={1.2}
        numberOfLines={1}
        style={[
          styles.initials,
          isAgent && styles.agentText,
          prominent && styles.prominentText,
        ]}
      >
        {avatarInitials(name)}
      </Text>
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    fallback: {
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
      backgroundColor: theme.palette.bubbleIncoming,
    },
    agent: { backgroundColor: theme.palette.text },
    agentText: { color: theme.palette.surface },
    prominent: { backgroundColor: theme.palette.bubbleOutgoing },
    prominentText: { color: theme.palette.bubbleOutgoingText },
    initials: {
      color: theme.palette.primary,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
    },
  }),
);
