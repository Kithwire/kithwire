import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { useTheme, type CardRenderProps } from "@kithwire/chat-react-native";

/** Product-owned renderer; validate metadata and await gateway acknowledgment. */
export function ReviewSummaryCard({
  content,
  metadata,
  actions,
  onAction,
}: CardRenderProps) {
  const { palette } = useTheme();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title =
    typeof metadata.title === "string" ? metadata.title : "Review summary";
  const acknowledged = actions.some(
    (action) => action.action === "acknowledge",
  );
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: palette.surface, borderColor: palette.border },
      ]}
    >
      <Text style={{ color: palette.text, fontWeight: "600" }}>{title}</Text>
      <Text style={{ color: palette.text }}>{content}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: pending || acknowledged }}
        disabled={pending || acknowledged}
        style={styles.button}
        onPress={async () => {
          setPending(true);
          setError(null);
          try {
            await onAction("acknowledge");
          } catch (error) {
            setError(
              error instanceof Error ? error.message : "Please try again.",
            );
          } finally {
            setPending(false);
          }
        }}
      >
        <Text style={{ color: palette.primary }}>
          {acknowledged ? "Acknowledged" : pending ? "Saving…" : "Acknowledge"}
        </Text>
      </Pressable>
      {error && (
        <Text accessibilityLiveRegion="polite" style={{ color: palette.error }}>
          {error}
        </Text>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  card: { padding: 16, gap: 10, borderRadius: 12, borderWidth: 1 },
  button: { minHeight: 44, justifyContent: "center" },
});
