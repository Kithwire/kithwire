import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import {
  fileTypeLabel,
  formatFileSize,
  type Attachment,
  type Message,
  attachmentKind,
  type AttachmentKind,
} from "@kithwire/chat-core";
import { useLocalization } from "../../../localization/provider";
import { useTheme } from "../../../providers/ThemeProvider";
import { cacheThemeStyles } from "../../../theme/cacheThemeStyles";
import type { ChatTheme } from "../../../theme/types";
import { KithwireIcon } from "../../icons/KithwireIcon";
import { AttachmentSheet } from "./AttachmentSheet";
import { type PreviewState, useAttachmentTile } from "./use-attachment-tile";

function useTileLabel(kind: AttachmentKind, name: string, busy: boolean) {
  const strings = useLocalization();
  if (busy) return strings.OPENING;
  const verb =
    kind === "image"
      ? strings.OPEN_FILE
      : kind === "video"
        ? strings.PLAY_VIDEO
        : strings.FILE_DETAILS;
  return `${verb}: ${name}`;
}

function ImagePreview({
  url,
  attachment,
  preview,
  onPreview,
}: {
  url: string | undefined;
  attachment: Attachment;
  preview: PreviewState;
  onPreview: (state: PreviewState) => void;
}) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const shown = url !== undefined && preview !== "failed";
  return (
    <>
      {shown && (
        <Image
          source={{ uri: url }}
          accessibilityLabel={attachment.fileName}
          resizeMode="cover"
          style={styles.image}
          onLoad={() => onPreview("ready")}
          onError={() => onPreview("failed")}
        />
      )}
      {preview !== "ready" && (
        <Text accessibilityLiveRegion="polite" style={styles.placeholderText}>
          {shown ? strings.LOADING_PREVIEW : strings.PREVIEW_UNAVAILABLE}
        </Text>
      )}
    </>
  );
}

function FileRow({
  attachment,
  kind,
  name,
  busy,
}: {
  attachment: Attachment;
  kind: AttachmentKind;
  name: string;
  busy: boolean;
}) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const video = kind === "video";
  const typeLabel = fileTypeLabel(
    attachment.fileName,
    strings.FILE_TYPE_GENERIC,
  );
  const sizeLabel = formatFileSize(attachment.fileSize);
  const metaText = [typeLabel, sizeLabel].filter(Boolean).join(" · ");
  return (
    <>
      <KithwireIcon name={video ? "play" : "file"} />
      <View style={styles.fileInfo}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={styles.fileName}>
          {busy ? strings.OPENING : name}
        </Text>
        <Text testID="attachment-meta" style={styles.fileMeta}>
          {metaText}
        </Text>
      </View>
      <KithwireIcon name={busy ? "pending" : video ? "play" : "download"} />
    </>
  );
}

/** One attachment: an inline image or a file row, opening a sheet when tapped. */
export function AttachmentTile({
  attachment,
  message,
}: {
  attachment: Attachment;
  message: Message;
}) {
  const strings = useLocalization();
  const theme = useTheme();
  const styles = makeStyles(theme);
  const tile = useAttachmentTile(message, attachment);
  const { url, preview, busy, error } = tile;
  const kind = attachmentKind(attachment);
  const name = attachment.fileName || strings.ATTACHMENT;
  const tileLabel = useTileLabel(kind, name, busy);

  return (
    <View testID="attachment-tile" style={styles.wrapper}>
      <Pressable
        testID="attachment-open"
        accessibilityRole="button"
        accessibilityLabel={tileLabel}
        accessibilityState={{ disabled: busy, busy }}
        disabled={busy}
        onPress={tile.openTile}
        style={kind === "image" ? styles.media : styles.tile}
      >
        {kind === "image" ? (
          <ImagePreview
            url={url}
            attachment={attachment}
            preview={preview}
            onPreview={tile.setPreview}
          />
        ) : (
          <FileRow
            attachment={attachment}
            kind={kind}
            name={name}
            busy={busy}
          />
        )}
      </Pressable>
      {kind === "image" && preview === "failed" && (
        <Pressable
          accessibilityRole="button"
          onPress={tile.retryPreview}
          style={styles.retryButton}
        >
          <KithwireIcon name="retry" color={theme.palette.primary} size={16} />
          <Text style={styles.retryText}>{strings.RETRY_PREVIEW}</Text>
        </Pressable>
      )}
      {error && (
        <Text accessibilityRole="alert" style={styles.errorText}>
          {error}
        </Text>
      )}
      {tile.open && url !== undefined && (
        <AttachmentSheet
          attachment={attachment}
          kind={kind}
          url={url}
          usableUrl={tile.usableUrl}
          onClose={tile.close}
        />
      )}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    wrapper: { maxWidth: "100%", gap: theme.spacing?.xs ?? 4 },
    tile: {
      borderWidth: 1,
      borderRadius: theme.radius?.control ?? 12,
      padding: theme.spacing?.md ?? 12,
      gap: theme.spacing?.md ?? 12,
      flexDirection: "row",
      alignItems: "center",
      minHeight: 72,
      backgroundColor: theme.palette.surface,
      borderColor: theme.palette.controlBorder,
    },
    media: {
      borderRadius: theme.radius?.card ?? 24,
      overflow: "hidden",
      minHeight: 180,
      backgroundColor: theme.palette.bubbleIncoming,
      borderColor: theme.palette.controlBorder,
    },
    image: {
      width: "100%",
      height: 180,
    },
    placeholderText: {
      color: theme.palette.textMuted,
      padding: theme.spacing?.md ?? 12,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
    },
    fileInfo: { flex: 1, gap: theme.spacing?.xs ?? 4 },
    fileName: {
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "500",
      color: theme.palette.text,
    },
    fileMeta: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    retryButton: {
      minHeight: 48,
      paddingHorizontal: theme.spacing?.md ?? 12,
      paddingVertical: theme.spacing?.md ?? 12,
      borderRadius: theme.radius?.control ?? 12,
      borderWidth: 1,
      borderColor: theme.palette.controlBorder,
      backgroundColor: theme.palette.bubbleIncoming,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing?.sm ?? 8,
    },
    retryText: {
      color: theme.palette.primary,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "500",
    },
    errorText: {
      color: theme.palette.error,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
    },
  }),
);
