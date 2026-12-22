import { useLocalization } from "../../localization/provider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import React, { useState } from "react";
import {
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import type { CardRenderProps } from "./types";
import { parseWebUrl } from "@kithwire/chat-core";

export function LinkPreviewCard({ metadata }: CardRenderProps) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const [openError, setOpenError] = useState(false);
  const link = parseWebUrl(metadata["url"]);
  const title = typeof metadata.title === "string" ? metadata.title : undefined;
  const description =
    typeof metadata.description === "string" ? metadata.description : undefined;
  const image = parseWebUrl(metadata["imageUrl"]);

  // A link preview thumbnail is a remote URL the sender does not control:
  // it can 404, be blocked, or time out. Drop the <Image> when that happens
  // instead of leaving an empty grey box in the card.
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <Pressable
      style={styles.card}
      accessibilityRole="link"
      disabled={!link}
      onPress={() => {
        if (link) {
          setOpenError(false);
          Linking.openURL(link.href).catch(() => setOpenError(true));
        }
      }}
    >
      {image && !imageFailed && (
        <Image
          source={{ uri: image.href }}
          style={styles.image}
          onError={() => setImageFailed(true)}
        />
      )}
      <View style={styles.body}>
        {link && (
          <Text style={styles.link} numberOfLines={4}>
            {link.host}
          </Text>
        )}
        {title && (
          <Text style={styles.title} numberOfLines={4}>
            {title}
          </Text>
        )}
        {description && (
          <Text style={styles.description} numberOfLines={2}>
            {description}
          </Text>
        )}
        {openError && (
          <Text accessibilityRole="alert" style={styles.error}>
            {strings.OPEN_FILE_RETRY_ERROR}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    card: {
      flexDirection: "row",
      borderWidth: 1,
      borderColor: theme.palette.controlBorder,
      borderRadius: theme.radius?.card ?? 24,
      overflow: "hidden",
      // Give the flex body space inside the shrink-wrapped message bubble.
      width: 280,
      maxWidth: "100%",
      backgroundColor: theme.palette.surface,
    },
    image: {
      width: 72,
      height: 72,
    },
    body: {
      flex: 1,
      padding: theme.spacing?.md ?? 12,
      gap: theme.spacing?.xs ?? 4,
    },
    title: {
      fontWeight: "600",
      fontSize: theme.typography.fontSize.large,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.text,
    },
    description: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    link: {
      fontWeight: "500",
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.primary,
    },
    error: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.error,
    },
  }),
);
