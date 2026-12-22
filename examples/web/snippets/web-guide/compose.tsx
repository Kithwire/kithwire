import {
  ChatUI,
  ConnectionStatus,
  InfiniteList,
  isVisibleTo,
  MessageContent,
  MessageInput,
  newestReadableId,
  readByOthersUpTo,
  TypingIndicatorBubble,
  useChannel,
  useMessages,
  useKithwireChat,
  useReadReceipts,
  useTypingIndicator,
  useUpload,
  useUserNames,
} from "@kithwire/chat-react";
import { useEffect } from "react";

// #region chat-ui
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
    />
  );
}
// #endregion

// #region headless
function CustomChat({ channelId }: { channelId: string }) {
  const { connectionState, currentUser } = useKithwireChat();
  const { channel } = useChannel(channelId);
  const { messages, status, sendMessage, loadMore, reload } =
    useMessages(channelId);
  const { typingUserIds, startTyping, stopTyping } =
    useTypingIndicator(channelId);
  const { markAsRead } = useReadReceipts(channelId);
  const { uploadAndSend, uploading } = useUpload(channelId);
  const nameOf = useUserNames();

  // Read receipts are yours here: mark the newest message someone else sent.
  const newest = newestReadableId(messages, currentUser);
  useEffect(() => {
    if (newest !== undefined) markAsRead(newest);
  }, [newest, markAsRead]);

  const agents = new Set(
    channel?.participants.filter((p) => p.isAgent).map((p) => p.userId),
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <ConnectionStatus state={connectionState} />
      {status === "error" && (
        <button type="button" onClick={reload}>
          Messages could not be loaded. Retry
        </button>
      )}
      <InfiniteList onLoadPrevious={loadMore} messageCount={messages.length}>
        {messages
          .filter((message) => isVisibleTo(message, currentUser))
          .map((message) => (
            <div key={message.clientMsgId || message.id}>
              <small>{nameOf(message.senderId) ?? "Someone"}</small>
              <MessageContent
                message={message}
                isOwn={message.senderId === currentUser}
                senderIsAgent={agents.has(message.senderId)}
              />
            </div>
          ))}
      </InfiniteList>
      <TypingIndicatorBubble userIds={typingUserIds} />
      <MessageInput
        onSend={sendMessage}
        onTypingChange={(typing) => (typing ? startTyping() : stopTyping())}
        onAttach={(file) => void uploadAndSend(file)}
        uploading={uploading}
        disabled={connectionState === "unauthorized"}
      />
    </div>
  );
}
// #endregion

export { Conversation, CustomChat };
