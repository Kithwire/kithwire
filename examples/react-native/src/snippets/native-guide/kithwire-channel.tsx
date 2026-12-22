import { Pressable, Text, View } from "react-native";
import {
  type ChatHeaderProps,
  KithwireChannel,
} from "@kithwire/chat-react-native";

// #region modules
// Defined outside the screen, so the module keeps its identity between renders.
function SupportHeader({ channel, onPressLeft }: ChatHeaderProps) {
  return (
    <View style={{ flexDirection: "row", padding: 12 }}>
      <Pressable accessibilityRole="button" onPress={onPressLeft}>
        <Text>Back</Text>
      </Pressable>
      <Text>{String(channel.metadata.subject ?? "Support")}</Text>
    </View>
  );
}

const modules = { Header: SupportHeader };

export function SupportScreen(props: {
  channelId: string;
  onBack: () => void;
}) {
  return (
    <KithwireChannel
      channelId={props.channelId}
      onBack={props.onBack}
      modules={modules}
      onBeforeSendMessage={(params) => ({
        ...params,
        metadata: { ...params.metadata, source: "mobile" },
      })}
      onSendFailed={(error) => console.warn("Not sent", error)}
    />
  );
}
// #endregion
