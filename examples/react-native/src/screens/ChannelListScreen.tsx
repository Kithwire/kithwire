import React, { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  useChannel,
  useKithwireChatContext,
  useConnectionState,
  useTheme,
  Avatar,
} from "@kithwire/chat-react-native";
import { SEED, findUser } from "../seed";
import type { RootStackParamList } from "../navigation";

/**
 * Static list of the seeded demo channels.
 *
 * The Kithwire framework does NOT own channel discovery — product teams fetch
 * the list from their own backend and pass channel IDs into the SDK. For
 * the sample we just render the seed file.
 */
type Props = NativeStackScreenProps<RootStackParamList, "Channels">;

export function ChannelListScreen({ navigation }: Props) {
  const styles = useChannelListStyles();
  const { currentUserId } = useKithwireChatContext();
  const connectionState = useConnectionState();
  // Which screen a channel opens in: the hooks, or one <KithwireChannel>.
  const [connected, setConnected] = useState(false);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Channels</Text>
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
      <FlatList
        data={SEED.channels}
        keyExtractor={(c) => c.id}
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.name}
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            onPress={() =>
              connected
                ? navigation.navigate("ConnectedChat", { channelId: item.id })
                : navigation.navigate("Chat", {
                    channelId: item.id,
                    channelName: item.name,
                  })
            }
          >
            <Avatar name={item.name} size={44} />
            <ChannelSummary id={item.id} name={item.name} />
          </Pressable>
        )}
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
    title: {
      fontSize: 26,
      letterSpacing: -0.7,
      fontWeight: "700",
      color: theme.palette.text,
    },
    subtitle: {
      fontSize: 13,
      color: theme.palette.textMuted,
      marginTop: 4,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 20,
      paddingVertical: 14,
      backgroundColor: theme.palette.surface,
    },
    rowPressed: {
      backgroundColor: theme.palette.bubbleIncoming,
    },
    rowText: {
      flex: 1,
      marginStart: 14,
    },
    rowTitle: {
      fontSize: 16,
      fontWeight: "600",
      color: theme.palette.text,
    },
    rowMeta: {
      fontSize: 13,
      color: theme.palette.textMuted,
      marginTop: 2,
    },
    unread: {
      alignSelf: "flex-start",
      marginTop: 6,
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: theme.radius?.pill ?? 24,
      fontWeight: "600",
      fontSize: theme.typography.fontSize.small,
      backgroundColor: theme.palette.bubbleOutgoing,
      color: theme.palette.bubbleOutgoingText,
    },
    separator: {
      height: 1,
      backgroundColor: theme.palette.bubbleIncoming,
      marginStart: 78,
    },
  });

function ChannelSummary({ id, name }: { id: string; name: string }) {
  const styles = useChannelListStyles();
  // Sample-only: one useChannel per row keeps the demo self-contained and its
  // last message and unread count live. Kithwire has no channel-list API;
  // production hosts should get summaries from their own channel discovery
  // service in one batched call.
  const { channel } = useChannel(id);
  const last = channel?.lastMessage;
  return (
    <View style={styles.rowText}>
      <Text style={styles.rowTitle}>{name}</Text>
      {last && (
        <Text numberOfLines={1} style={styles.rowMeta}>
          {last.isDeleted
            ? "Message deleted"
            : last.content || last.attachments?.[0]?.fileName || "Attachment"}
        </Text>
      )}
      {last && (
        <Text style={styles.rowMeta}>
          {new Date(last.createdAt).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </Text>
      )}
      {!!channel?.unreadCount && (
        <Text style={styles.unread}>{channel.unreadCount} unread</Text>
      )}
    </View>
  );
}
