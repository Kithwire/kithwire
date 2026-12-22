import type { ReactNode } from "react";
import { Text } from "react-native";
import {
  type ChatHeaderProps,
  createChatFragment,
  useChannel,
} from "@kithwire/chat-react-native";

declare function MyHeader(props: ChatHeaderProps): ReactNode;

// #region compose
// Once, outside your components. Any of Header, MessageList and Input.
const ChatFragment = createChatFragment({ Header: MyHeader });

function ChatScreen(props: { channelId: string; onBack: () => void }) {
  const { channel } = useChannel(props.channelId);
  if (!channel) return <Text>Loading…</Text>;
  return <ChatFragment channel={channel} onPressHeaderLeft={props.onBack} />;
}
// #endregion

export { ChatScreen };
