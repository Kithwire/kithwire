import React, { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  type ChannelSummary,
  formatUnreadTotalBadge,
  KithwireChannelList,
  useConnectionState,
  useKithwireChatContext,
  useTheme,
  useTotalUnreadCount,
} from "@kithwire/chat-react-native";
import { findChannel, findUser } from "../seed";
import type { RootStackParamList } from "../navigation";

/**
 * Live end-user channel list powered by `<KithwireChannelList>` and
 * `useTotalUnreadCount`.
 */
type Props = NativeStackScreenProps<RootStackParamList, "Channels">;

export function ChannelListScreen({ navigation }: Props) {
  const styles = useChannelListStyles();
  const { currentUserId } = useKithwireChatContext();
  const connectionState = useConnectionState();
  const { unreadMessages, capped } = useTotalUnreadCount();
  // Which screen a channel opens in: the hooks, or one <KithwireChannel>.
  const [connected, setConnected] = useState(false);

  const handleSelectChannel = useCallback(
    (channel: ChannelSummary) => {
      if (connected) {
        navigation.navigate("ConnectedChat", { channelId: channel.id });
        return;
      }
      const metaName =
        typeof channel.metadata?.name === "string"
          ? channel.metadata.name.trim()
          : "";
      const metaTitle =
        typeof channel.metadata?.title === "string"
          ? channel.metadata.title.trim()
          : "";
      const channelName =
        metaName || metaTitle || findChannel(channel.id)?.name || channel.type;
      navigation.navigate("Chat", {
        channelId: channel.id,
        channelName,
      });
    },
    [connected, navigation],
  );

  const totalUnreadLabel = formatUnreadTotalBadge(unreadMessages, capped);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Channels</Text>
          {totalUnreadLabel !== null && (
            <View testID="total-unread-badge" style={styles.totalUnread}>
              <Text style={styles.totalUnreadText}>{totalUnreadLabel}</Text>
            </View>
          )}
        </View>
        <Text style={styles.subtitle}>
          Signed in as {findUser(currentUserId)?.displayName ?? "a demo user"}
          {" · "}
          {connectionState}
        </Text>
      </View>
      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: connected }}
        accessibilityLabel="Open channels with KithwireChannel"
        testID="screen-toggle"
        style={styles.row}
        onPress={() => setConnected(!connected)}
      >
        <Text style={styles.rowTitle}>
          {connected
            ? "Opening with <KithwireChannel>"
            : "Opening the screen composed from hooks"}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Component review"
        style={styles.row}
        onPress={() => navigation.navigate("VisualReview")}
      >
        <Text style={styles.rowTitle}>Component review</Text>
      </Pressable>
      <KithwireChannelList
        onSelectChannel={handleSelectChannel}
        testID="example-channel-list"
      />
    </View>
  );
}

function useChannelListStyles() {
  const theme = useTheme();
  return useMemo(() => makeStyles(theme), [theme]);
}

const makeStyles = (theme: ReturnType<typeof useTheme>) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.palette.surface,
    },
    header: {
      backgroundColor: theme.palette.background,
      paddingHorizontal: 20,
      paddingTop: 12,
      paddingBottom: 16,
      borderBottomWidth: 1,
      borderBottomColor: theme.palette.border,
    },
    titleRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
    },
    title: {
      fontSize: 26,
      letterSpacing: -0.7,
      fontWeight: "700",
      color: theme.palette.text,
    },
    totalUnread: {
      minWidth: 24,
      height: 24,
      paddingHorizontal: 8,
      borderRadius: theme.radius?.pill ?? 24,
      backgroundColor: theme.palette.bubbleOutgoing,
      alignItems: "center",
      justifyContent: "center",
    },
    totalUnreadText: {
      fontSize: theme.typography.fontSize.small,
      fontWeight: "600",
      color: theme.palette.bubbleOutgoingText,
    },
    subtitle: {
      fontSize: 13,
      color: theme.palette.textMuted,
      marginTop: 4,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 48,
      paddingHorizontal: 20,
      paddingVertical: 12,
      backgroundColor: theme.palette.surface,
      borderBottomWidth: 1,
      borderBottomColor: theme.palette.border,
    },
    rowTitle: {
      fontSize: 16,
      fontWeight: "600",
      color: theme.palette.text,
    },
  });
