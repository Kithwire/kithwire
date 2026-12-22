import React, { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  Dimensions,
  Image,
  Linking,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  formatFileSize,
  type Attachment,
  type AttachmentKind,
} from "@kithwire/chat-core";
import { useLocalization } from "../../../localization/provider";
import { useTheme } from "../../../providers/ThemeProvider";
import { cacheThemeStyles } from "../../../theme/cacheThemeStyles";
import type { ChatTheme } from "../../../theme/types";
import { KithwireIcon } from "../../icons/KithwireIcon";

interface Props {
  attachment: Attachment;
  kind: AttachmentKind;
  url: string;
  /** A URL that is still valid when the user asks to open it. */
  usableUrl: (failedToLoad: boolean) => Promise<string>;
  onClose: () => void;
}

/** Full-screen preview for images, and a details sheet that hands videos and documents to the OS. */
export function AttachmentSheet({
  attachment,
  kind,
  url,
  usableUrl,
  onClose,
}: Props) {
  const strings = useLocalization();
  const theme = useTheme();
  const styles = makeStyles(theme);
  const [error, setError] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState(url);
  const [imageFailed, setImageFailed] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(true);

  useEffect(() => {
    setCurrentUrl(url);
    setImageFailed(false);
  }, [url]);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((enabled) => {
        if (mounted) setReduceMotion(Boolean(enabled));
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.(
      "reduceMotionChanged",
      (enabled) => {
        if (mounted) setReduceMotion(Boolean(enabled));
      },
    );
    return () => {
      mounted = false;
      sub?.remove?.();
    };
  }, []);

  const name = attachment.fileName || strings.ATTACHMENT;
  const action = kind === "video" ? strings.PLAY_VIDEO : strings.DOWNLOAD;
  const windowHeight = Dimensions.get("window").height || 800;
  const safeImageHeight = Math.min(
    480,
    Math.max(240, Math.round(windowHeight * 0.55)),
  );
  const sizeLabel = formatFileSize(attachment.fileSize);
  const detailsMeta = [attachment.mimeType, sizeLabel]
    .filter(Boolean)
    .join(" · ");

  async function openExternally() {
    try {
      await Linking.openURL(await usableUrl(false));
      setError(null);
    } catch {
      setError(strings.OPEN_FILE_ERROR);
    }
  }

  async function retryImage() {
    try {
      const fresh = await usableUrl(true);
      setCurrentUrl(fresh);
      setImageFailed(false);
      setError(null);
    } catch {
      setError(strings.FILE_RETRY_ERROR);
    }
  }

  return (
    <Modal
      visible
      animationType={reduceMotion ? "none" : "slide"}
      onRequestClose={onClose}
      presentationStyle="pageSheet"
    >
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.sheet}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={strings.CLOSE_PREVIEW}
            onPress={onClose}
            style={[styles.button, styles.closeButton]}
          >
            <Text style={styles.buttonText}>{strings.CLOSE}</Text>
          </Pressable>
          <Text style={styles.title}>{name}</Text>
          {kind === "image" ? (
            imageFailed ? (
              <View style={styles.imageErrorWrap}>
                <Text style={styles.meta}>{strings.PREVIEW_UNAVAILABLE}</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={retryImage}
                  style={styles.retryButton}
                >
                  <KithwireIcon
                    name="retry"
                    color={theme.palette.primary}
                    size={16}
                  />
                  <Text style={styles.buttonText}>{strings.RETRY_PREVIEW}</Text>
                </Pressable>
              </View>
            ) : (
              <ScrollView
                contentContainerStyle={styles.scrollContent}
                maximumZoomScale={4}
              >
                <Image
                  source={{ uri: currentUrl }}
                  accessibilityLabel={name}
                  resizeMode="contain"
                  onError={() => setImageFailed(true)}
                  style={[styles.image, { height: safeImageHeight }]}
                />
              </ScrollView>
            )
          ) : (
            <View style={styles.details}>
              {detailsMeta !== "" && (
                <Text style={styles.meta}>{detailsMeta}</Text>
              )}
              {kind === "document" && (
                <Text style={styles.hint}>{strings.DOCUMENT_HINT}</Text>
              )}
              <Pressable
                testID="attachment-sheet-action"
                accessibilityRole="button"
                accessibilityLabel={`${action}: ${name}`}
                style={styles.button}
                onPress={openExternally}
              >
                <Text style={styles.buttonText}>{action}</Text>
              </Pressable>
            </View>
          )}
          {error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: theme.palette.background },
    sheet: {
      flex: 1,
      backgroundColor: theme.palette.background,
      padding: theme.spacing?.lg ?? 16,
    },
    button: {
      minHeight: 48,
      paddingHorizontal: theme.spacing?.lg ?? 16,
      paddingVertical: theme.spacing?.md ?? 12,
      borderRadius: theme.radius?.control ?? 12,
      borderWidth: 1,
      borderColor: theme.palette.controlBorder,
      backgroundColor: theme.palette.bubbleIncoming,
      alignItems: "center",
      justifyContent: "center",
    },
    retryButton: {
      minHeight: 48,
      paddingHorizontal: theme.spacing?.lg ?? 16,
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
    closeButton: { alignSelf: "flex-end" },
    buttonText: {
      color: theme.palette.primary,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "500",
    },
    title: {
      color: theme.palette.text,
      fontSize: theme.typography.fontSize.large,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      marginVertical: theme.spacing?.lg ?? 16,
    },
    scrollContent: { flexGrow: 1, justifyContent: "center" },
    image: { width: "100%" },
    imageErrorWrap: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing?.md ?? 12,
    },
    details: { gap: theme.spacing?.lg ?? 16 },
    meta: {
      color: theme.palette.textMuted,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
    },
    hint: {
      color: theme.palette.text,
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
    },
    error: {
      color: theme.palette.error,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      marginTop: theme.spacing?.sm ?? 8,
    },
  }),
);
