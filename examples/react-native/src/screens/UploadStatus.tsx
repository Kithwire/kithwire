import React from "react";
import { Text } from "react-native";
import { UploadErrorNotice, useTheme } from "@kithwire/chat-react-native";

/** The sample's inline upload feedback, shared with its component review. */
export function UploadStatus({
  uploading,
  error,
  onRetry,
  onDismiss,
}: {
  uploading: boolean;
  error: string | null;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const { palette } = useTheme();
  return (
    <>
      {uploading && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: palette.textMuted, padding: 12 }}
        >
          Uploading attachment…
        </Text>
      )}
      {error && (
        <UploadErrorNotice
          error={error}
          onRetry={onRetry}
          onDismiss={onDismiss}
        />
      )}
    </>
  );
}
