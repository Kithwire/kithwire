import {
  ChatUI,
  readByOthersUpTo,
  useChannel,
  useMessages,
  useKithwireChat,
  useReadReceipts,
  useTypingIndicator,
} from "@kithwire/chat-react";

// #region compose
function Conversation({ channelId }: { channelId: string }) {
  const { connectionState, currentUser } = useKithwireChat();
  const { channel } = useChannel(channelId);
  const { messages, loading, sendMessage, resend, loadMore } =
    useMessages(channelId);
  const { typingUserIds } = useTypingIndicator(channelId);
  const { receipts } = useReadReceipts(channelId);

  if (!channel) return <p>Loading…</p>;
  return (
    <ChatUI
      channel={channel}
      messages={messages}
      loading={loading}
      currentUserId={currentUser}
      connectionState={connectionState}
      typingUserIds={typingUserIds}
      readUpTo={readByOthersUpTo(receipts, currentUser)}
      onSend={sendMessage}
      onResend={resend}
      onLoadMore={loadMore}
      renderChannelHeader={({ channel }) => <h2>{channel.type}</h2>}
    />
  );
}
// #endregion

export { Conversation };
