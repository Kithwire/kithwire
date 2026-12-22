import { useUserNames } from "../../hooks/useUserNames";
import { useLocalization } from "../../localization/provider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useFontScaleKey } from "../../theme/use-font-scale";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import { parseActionOptions } from "@kithwire/chat-core";
import type { CardRenderProps } from "./types";
import { useCardActionSubmit } from "./use-card-action-submit";

/**
 * Sample action card. `onAction` is supplied by the SDK: it records the
 * answer through the gateway and resolves on ack. Every participant then
 * receives the updated card through `metadata._actions`, surfaced here as
 * `actions`, so both clients flip to "answered" together.
 */
export function ActionCard({
  metadata,
  content,
  actions,
  currentUserId,
  onAction,
}: CardRenderProps) {
  const strings = useLocalization();
  const nameOf = useUserNames();
  const styles = makeStyles(useTheme());
  const fontScaleKey = useFontScaleKey();
  const { pendingId, error, submit } = useCardActionSubmit(onAction);

  const title = typeof metadata.title === "string" ? metadata.title : undefined;
  const body = typeof metadata.body === "string" ? metadata.body : content;
  const options = parseActionOptions(metadata);

  const latest = actions[actions.length - 1];
  const answered = latest !== undefined;
  const labelFor = (id: string) =>
    options.find((o) => o.id === id)?.label ?? id;
  const who =
    latest?.userId === currentUserId
      ? strings.YOU
      : latest && (nameOf(latest.userId) ?? strings.UNKNOWN_USER);

  const disabled = answered || pendingId !== null;
  // A failed local attempt is moot once any participant's answer lands, so
  // the error is derived from the unanswered state rather than cleared by hand.
  const visibleError = answered ? null : error;

  return (
    <View key={`ac-${fontScaleKey}`} style={styles.card}>
      {title && <Text style={styles.title}>{title}</Text>}
      {body && <Text style={styles.body}>{body}</Text>}
      {!answered && options.length > 0 && (
        <View style={styles.actions}>
          {options.map((action, index) => {
            const pending = pendingId === action.id;
            // Pending and inactive actions stay opaque: muted text on the filled control.
            const primary = index === 0 && !disabled;
            return (
              <Pressable
                key={action.id}
                testID={`action-card-button-${action.id}`}
                accessibilityRole="button"
                accessibilityState={{ disabled, busy: pending }}
                onPress={() => submit(action.id)}
                disabled={disabled}
                style={({ pressed }) => [
                  styles.button,
                  primary && styles.primaryButton,
                  disabled && styles.inactiveButton,
                  pressed && styles.buttonPressed,
                ]}
              >
                <Text
                  style={[
                    styles.buttonText,
                    primary && styles.primaryText,
                    disabled && styles.inactiveText,
                  ]}
                >
                  {pending ? strings.SENDING : action.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {latest && (
        <Text accessibilityLiveRegion="polite" style={styles.answered}>
          {who} {strings.ANSWERED}: {labelFor(latest.action)}
        </Text>
      )}
      {visibleError && (
        <View accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Text style={styles.error}>{visibleError}</Text>
          <Text style={styles.errorHint}>{strings.ACTION_RETRY}</Text>
        </View>
      )}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) => {
  const bodySize = theme.typography.fontSize.large;
  const bodyLineHeight = Math.round(bodySize * 1.5);
  return StyleSheet.create({
    card: {
      borderWidth: 1,
      borderColor: theme.palette.border,
      borderRadius: theme.radius?.card ?? 24,
      padding: theme.spacing?.card ?? 16,
      width: 300,
      maxWidth: "100%",
      backgroundColor: theme.palette.surface,
      gap: theme.spacing?.md ?? 12,
    },
    title: {
      fontWeight: "600",
      fontSize: theme.typography.fontSize.title,
      lineHeight: Math.max(
        bodyLineHeight,
        Math.round(theme.typography.fontSize.title * 1.3),
      ),
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.text,
    },
    body: {
      fontSize: bodySize,
      lineHeight: bodyLineHeight,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.text,
    },
    // Actions stack full-width; the first entry in metadata.actions is primary.
    actions: {
      flexDirection: "column",
      gap: theme.spacing?.sm ?? 8,
      marginTop: theme.spacing?.xs ?? 4,
    },
    button: {
      alignSelf: "stretch",
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: theme.spacing?.lg ?? 16,
      paddingVertical: theme.spacing?.md ?? 12,
      minHeight: 48,
      borderRadius: theme.radius?.pill ?? 24,
      borderWidth: 1,
      borderColor: "transparent",
      backgroundColor: theme.palette.bubbleIncoming,
    },
    inactiveButton: { borderColor: theme.palette.controlBorder },
    primaryButton: {
      backgroundColor: theme.palette.action ?? theme.palette.text,
    },
    primaryText: {
      color: theme.palette.actionText ?? theme.palette.surface,
      fontWeight: "600",
    },
    // Both pressed label/fill pairs are measured in scripts/design/contrast-pairs.mjs.
    buttonPressed: { opacity: 0.85 },
    buttonText: {
      fontSize: bodySize,
      lineHeight: bodyLineHeight,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "500",
      color: theme.palette.text,
    },
    inactiveText: { color: theme.palette.textMuted },
    answered: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      paddingTop: theme.spacing?.xs ?? 4,
      color: theme.palette.success,
    },
    error: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.error,
    },
    errorHint: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
      marginTop: 2,
    },
  });
});
