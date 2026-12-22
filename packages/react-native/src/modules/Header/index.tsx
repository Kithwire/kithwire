import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useFontScaleKey } from "../../theme/use-font-scale";
import React from "react";
import { AgentBadge } from "../../components/AgentBadge";
import { Avatar } from "../../components/Avatar";
import { KithwireIcon } from "../../components/icons/KithwireIcon";
import { View, Text, Pressable, StyleSheet } from "react-native";
import type { ChatHeaderProps } from "../types";
import { useTheme } from "../../providers/ThemeProvider";
import { useLocalization } from "../../localization/provider";

function countOnline(
  participants: ChatHeaderProps["channel"]["participants"],
  presence: ChatHeaderProps["presence"],
): number | undefined {
  if (!participants.length) return undefined;
  let count = 0;
  for (const participant of participants) {
    const live = presence?.get(participant.userId);
    if (live !== undefined) {
      if (live === "online") count++;
    } else {
      if (
        participant.presenceKnown === false ||
        typeof participant.isOnline !== "boolean"
      )
        return undefined;
      if (participant.isOnline) count++;
    }
  }
  return count;
}

export function DefaultChatHeader({
  channel,
  presence,
  onPressLeft,
  onPressRight,
}: ChatHeaderProps) {
  const theme = useTheme();
  const styles = makeStyles(theme);
  const strings = useLocalization();
  const fontScaleKey = useFontScaleKey();
  const participants = channel.participants ?? [];
  const onlineCount = countOnline(participants, presence);
  const hasAgent = participants.some((p) => p.isAgent);
  const title =
    typeof channel.metadata?.name === "string"
      ? channel.metadata.name
      : strings.HEADER_TITLE(channel);

  return (
    <View testID="chat-header" style={styles.container}>
      {onPressLeft && <HeaderBackButton onPress={onPressLeft} />}
      <View style={styles.avatarWrap}>
        <Avatar name={title} size={36} prominent />
      </View>
      <View key={`hdr-${fontScaleKey}`} style={styles.info}>
        <Text testID="header-title" style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <View testID="header-participants" style={styles.participants}>
          <Text style={styles.subtitle} numberOfLines={1}>
            {strings.PARTICIPANT_COUNT(participants.length)}
          </Text>
          {hasAgent && <AgentBadge />}
        </View>
        {onlineCount !== undefined && (
          <Text
            testID="header-online"
            style={styles.subtitle}
            numberOfLines={1}
          >
            {strings.ONLINE_COUNT(onlineCount)}
          </Text>
        )}
      </View>
      {onPressRight && (
        <Pressable
          testID="header-action"
          accessibilityRole="button"
          accessibilityLabel={strings.MESSAGE_ACTIONS}
          onPress={onPressRight}
          style={styles.rightButton}
        >
          <KithwireIcon name="chevron" />
        </Pressable>
      )}
    </View>
  );
}

export function HeaderBackButton({ onPress }: { onPress: () => void }) {
  const styles = makeStyles(useTheme());
  const strings = useLocalization();
  return (
    <Pressable
      testID="header-back"
      accessibilityRole="button"
      accessibilityLabel={strings.BACK}
      onPress={onPress}
      style={styles.backButton}
    >
      <KithwireIcon name="back" />
    </Pressable>
  );
}

const makeStyles = cacheThemeStyles((theme: ReturnType<typeof useTheme>) =>
  StyleSheet.create({
    container: {
      flexDirection: "row",
      alignItems: "center",
      padding: theme.spacing?.md ?? 12,
      borderBottomWidth: 1,
      borderBottomColor: theme.palette.border,
      backgroundColor: theme.palette.surface,
    },
    backButton: {
      marginEnd: theme.spacing?.sm ?? 8,
      minHeight: 48,
      minWidth: 48,
      alignItems: "center",
      justifyContent: "center",
    },
    rightButton: {
      marginStart: theme.spacing?.sm ?? 8,
      minHeight: 48,
      minWidth: 48,
      alignItems: "center",
      justifyContent: "center",
    },
    avatarWrap: { marginEnd: theme.spacing?.md ?? 12 },
    info: { flex: 1 },
    title: {
      color: theme.palette.text,
      fontSize: theme.typography.fontSize.title,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
    },
    subtitle: {
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
      color: theme.palette.textMuted,
      marginTop: 2,
    },
    participants: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 6,
    },
  }),
);
