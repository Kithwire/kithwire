import React, { useMemo } from "react";
import { Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native";
import type { ChatTheme } from "@kithwire/chat-react-native";
import { SEED } from "../seed";

/**
 * First-run picker: sign in as Alice or Bob.
 *
 * This mirrors the web sample's UserPicker: no real auth, just a tap.
 * The session itself comes from the demo session backend (`getDemoToken`).
 */
export function PickerScreen({
  onPick,
  theme,
}: {
  onPick: (id: string) => void;
  theme: ChatTheme;
}) {
  const styles = useMemo(() => makeStyles(theme), [theme]);
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.card}>
        <Text style={styles.title}>Kithwire Chat Demo</Text>
        <Text style={styles.subtitle}>
          Pick an identity to try the chat. Run a second device (or the web
          sample) as the other user to watch messages flow live.
        </Text>
        <View style={styles.buttons}>
          {SEED.users.map((u) => (
            <Pressable
              key={u.id}
              style={({ pressed }) => [
                styles.userButton,
                pressed && styles.userButtonPressed,
              ]}
              onPress={() => onPick(u.id)}
            >
              <Text style={styles.userButtonText}>
                Sign in as {u.displayName}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
    </SafeAreaView>
  );
}

const makeStyles = (theme: ChatTheme) =>
  StyleSheet.create({
    safe: {
      flex: 1,
      backgroundColor: theme.palette.background,
      justifyContent: "center",
      paddingHorizontal: 24,
    },
    card: {
      backgroundColor: theme.palette.surface,
      borderRadius: theme.radius?.card ?? 18,
      borderWidth: 1,
      borderColor: theme.palette.border,
      padding: 24,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 5 },
      shadowOpacity: 0.09,
      shadowRadius: 12,
      elevation: 2,
    },
    title: {
      fontSize: 26,
      letterSpacing: -0.7,
      fontWeight: "700",
      marginBottom: 8,
      color: theme.palette.text,
    },
    subtitle: {
      fontSize: 14,
      color: theme.palette.textMuted,
      marginBottom: 20,
      lineHeight: 20,
    },
    buttons: {
      gap: 10,
    },
    userButton: {
      backgroundColor: theme.palette.bubbleOutgoing,
      paddingVertical: 14,
      borderRadius: theme.radius?.control ?? 12,
      alignItems: "center",
    },
    userButtonPressed: {
      transform: [{ scale: 0.98 }],
    },
    userButtonText: {
      color: theme.palette.bubbleOutgoingText,
      fontSize: 16,
      fontWeight: "600",
    },
  });
