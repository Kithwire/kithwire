import React, { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import {
  Avatar,
  KithwireIcon,
  useChannel,
  useFontScaleKey,
  useTheme,
  useUserNames,
} from "@kithwire/chat-react-native";

/** Keep the header in normal flow so Dynamic Type can grow both lines
 * without covering the list or changing the keyboard's coordinate origin. */
export function useChannelHeader(
  channelId: string,
  channelName: string,
  onBack: () => void,
) {
  const theme = useTheme();
  const fontScaleKey = useFontScaleKey();
  // The header strip is decorative; the chat works while it loads or fails.
  const { channel } = useChannel(channelId);
  const participants = useMemo(() => channel?.participants ?? [], [channel]);
  const nameOf = useUserNames();
  const names = participants
    .map((p) => nameOf(p.userId) ?? "Someone")
    .join(", ");

  // Participant.isAgent mirrors metadata.agent: a rendering hint, never authorization.
  const agentIds = useMemo(
    () => new Set(participants.filter((p) => p.isAgent).map((p) => p.userId)),
    [participants],
  );

  const header = (
    <View
      key={`hooks-hdr-${fontScaleKey}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        paddingVertical: 6,
        paddingRight: 12,
        borderBottomWidth: 1,
        borderBottomColor: theme.palette.border,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        onPress={onBack}
        style={{
          width: 48,
          height: 48,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <KithwireIcon name="back" />
      </Pressable>
      <Avatar name={channelName} size={36} prominent />
      <View style={{ flex: 1, marginLeft: 10 }}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={{ fontSize: 18, fontWeight: "600", color: theme.palette.text }}
        >
          {channelName}
        </Text>
        {names.length > 0 && (
          <Text
            numberOfLines={1}
            style={{ fontSize: 12, color: theme.palette.textMuted }}
          >
            {names}
          </Text>
        )}
      </View>
    </View>
  );
  return { agentIds, header };
}
