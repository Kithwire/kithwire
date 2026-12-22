import { useEffect, useMemo } from "react";
import { Text, View } from "react-native";
import {
  ConnectionStatusBanner,
  createChatFragment,
  DefaultChatHeader,
  DefaultChatInput,
  DefaultMessageList,
  newestReadableId,
  readByOthersUpTo,
  TypingIndicator,
  useChannel,
  useMessages,
  useKithwireChat,
  useReadReceipts,
  useTypingIndicator,
} from "@kithwire/chat-react-native";

// #region fragment
// Create the fragment once, outside your components.
const ChatFragment = createChatFragment();

function FragmentScreen(props: { channelId: string; onBack: () => void }) {
  const { channel, error } = useChannel(props.channelId);
  if (error) return <Text>This conversation can't be shown</Text>;
  if (!channel) return <Text>Loading…</Text>;
  return <ChatFragment channel={channel} onPressHeaderLeft={props.onBack} />;
}
// #endregion

// #region hooks-screen
function CustomChat({ channelId }: { channelId: string }) {
  const { connectionState, currentUser } = useKithwireChat();
  const { channel } = useChannel(channelId);
  const { messages, loading, error, sendMessage, resend, loadMore, reload } =
    useMessages(channelId);
  const { typingUserIds, startTyping, stopTyping } =
    useTypingIndicator(channelId);
  const { receipts, markAsRead } = useReadReceipts(channelId);

  // Read receipts are yours here: mark the newest message someone else sent.
  const newest = newestReadableId(messages, currentUser);
  useEffect(() => {
    if (newest !== undefined) markAsRead(newest);
  }, [newest, markAsRead]);

  const agentIds = useMemo(
    () =>
      new Set(
        channel?.participants.filter((p) => p.isAgent).map((p) => p.userId),
      ),
    [channel],
  );
  return (
    <View style={{ flex: 1 }}>
      <ConnectionStatusBanner state={connectionState} />
      {channel && <DefaultChatHeader channel={channel} />}
      <DefaultMessageList
        messages={messages}
        loading={loading}
        error={error}
        onRetry={reload}
        onLoadMore={loadMore}
        currentUserId={currentUser}
        agentIds={agentIds}
        readUpTo={readByOthersUpTo(receipts, currentUser)}
        onResend={resend}
      />
      <TypingIndicator userIds={typingUserIds} />
      <DefaultChatInput
        onSend={sendMessage}
        onTypingChange={(typing) => (typing ? startTyping() : stopTyping())}
        disabled={connectionState === "unauthorized"}
      />
    </View>
  );
}
// #endregion

export { CustomChat, FragmentScreen };
