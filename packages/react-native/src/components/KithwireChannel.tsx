import React, { useMemo } from "react";
import { Pressable, SafeAreaView, View, Text, StyleSheet } from "react-native";
import { createChatFragment } from "../fragment/createChatFragment";
import type { ChatBehaviorProps } from "../fragment/types";
import { useChannel } from "../hooks/useChannel";
import { useLocalization } from "../localization/provider";
import type { ChatModule } from "../modules/types";
import { HeaderBackButton } from "../modules/Header";
import { useKithwireChatContext } from "../providers/ChatProvider";
import { useTheme } from "../providers/ThemeProvider";
import { cacheThemeStyles } from "../theme/cacheThemeStyles";
import type { ChatTheme } from "../theme/types";
import { CardRegistry } from "./cards/CardRegistry";
import {
  CardRegistryContext,
  useCardRegistry,
} from "./cards/card-registry-context";
import type { CardRenderer } from "./cards/types";
import { ConnectionStatusBanner } from "./indicators/ConnectionStatusBanner";

export interface KithwireChannelProps extends ChatBehaviorProps {
  channelId: string;
  /**
   * Replaces the header, the message list or the composer (`Input`); each
   * gets the same props as the built-in one. Keep the components' identity
   * stable: define them outside the screen that renders `KithwireChannel`.
   */
  modules?: Partial<ChatModule>;
  /** Card renderers for this channel, over the provider's `cardRenderers`. */
  cardRenderers?: Record<string, CardRenderer>;
  /** Shows the header's back button. */
  onBack?: () => void;
}

/**
 * One channel, connected: its header, history, live messages and Streams,
 * who is typing, read receipts, uploads and the connection banner, from the
 * nearest `KithwireChatProvider`. It is `createChatFragment` plus loading the
 * channel; it fills its parent (`flex: 1`).
 */
export function KithwireChannel({
  channelId,
  modules,
  cardRenderers,
  onBack,
  ...behavior
}: KithwireChannelProps) {
  const { connectionState } = useKithwireChatContext();
  const { channel, error, reload } = useChannel(channelId);
  const styles = makeStyles(useTheme());
  const { Header, MessageList, Input } = modules ?? {};
  const Fragment = useMemo(
    () => createChatFragment({ Header, MessageList, Input }),
    [Header, MessageList, Input],
  );
  const inherited = useCardRegistry();
  const registry = useMemo(
    () =>
      cardRenderers
        ? CardRegistry.fromMap(cardRenderers, inherited)
        : inherited,
    [cardRenderers, inherited],
  );

  if (!channel) {
    const Container = (behavior.useSafeArea ?? true) ? SafeAreaView : View;
    const expired = connectionState === "unauthorized";
    return (
      <Container testID="kithwire-channel" style={styles.fill}>
        {onBack && (
          <View style={styles.navigation}>
            <HeaderBackButton onPress={onBack} />
          </View>
        )}
        {!expired && <ConnectionStatusBanner state={connectionState} />}
        <ChannelStatus
          expired={expired}
          onRetry={error && !expired ? reload : undefined}
        />
      </Container>
    );
  }
  return (
    <CardRegistryContext.Provider value={registry}>
      <Fragment {...behavior} channel={channel} onPressHeaderLeft={onBack} />
    </CardRegistryContext.Provider>
  );
}

function ChannelStatus({
  expired,
  onRetry,
}: {
  expired: boolean;
  onRetry?: () => void;
}) {
  const strings = useLocalization();
  const styles = makeStyles(useTheme());
  const unavailable = expired || !!onRetry;
  const label = expired
    ? strings.CONNECTION_UNAUTHORIZED
    : onRetry
      ? strings.CHANNEL_UNAVAILABLE
      : strings.LOADING;
  return (
    <View
      testID={unavailable ? "channel-unavailable" : "channel-loading"}
      accessibilityRole={unavailable ? "alert" : undefined}
      accessibilityLiveRegion="polite"
      style={styles.center}
    >
      <Text style={[styles.statusText, expired && styles.expired]}>
        {label}
      </Text>
      {onRetry && (
        <Pressable
          testID="channel-retry"
          accessibilityRole="button"
          onPress={onRetry}
          style={styles.retry}
        >
          <Text style={styles.retryText}>{strings.RETRY}</Text>
        </Pressable>
      )}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    fill: { flex: 1, backgroundColor: theme.palette.background },
    navigation: { flexDirection: "row", padding: theme.spacing?.md ?? 12 },
    expired: { color: theme.palette.error },
    center: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      backgroundColor: theme.palette.background,
    },
    statusText: {
      paddingHorizontal: theme.spacing?.lg ?? 16,
      textAlign: "center",
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
    },
    retry: {
      minHeight: 48,
      minWidth: 48,
      justifyContent: "center",
      alignItems: "center",
      paddingHorizontal: theme.spacing?.lg ?? 16,
    },
    retryText: {
      fontSize: theme.typography.fontSize.medium,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      color: theme.palette.primary,
    },
  }),
);
