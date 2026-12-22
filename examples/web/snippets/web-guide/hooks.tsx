import {
  useChannel,
  useChannels,
  useConnectionState,
  useMessageSearch,
  useMessages,
  usePresence,
  useKithwireChat,
  useReadReceipts,
  useStreams,
  useTotalUnreadCount,
  useTypingIndicator,
  useUpload,
  useUserNames,
} from "@kithwire/chat-react";

export function Hooks({ channelId }: { channelId: string }) {
  // #region hooks
  const { client, connectionState, connectionError, currentUser } =
    useKithwireChat();
  const state = useConnectionState();
  // "disconnected" | "connecting" | "connected" | "reconnecting" | "unauthorized"

  const {
    channels,
    loading: channelsLoading,
    hasMore: hasMoreChannels,
    loadMore: loadMoreChannels,
    refresh: refreshChannels,
  } = useChannels();
  const { unreadChannels, unreadMessages, capped } = useTotalUnreadCount();

  const {
    channel,
    loading: channelLoading,
    error: channelError,
  } = useChannel(channelId);

  const {
    messages, // confirmed by id, then pending sends and Stream placeholders
    status, // "loading" | "ready" | "error"
    error, // the last failed history request
    hasMore,
    loadingMore,
    sendMessage, // (params) => { localMessage, promise }
    resend, // (clientMsgId) => void, for a failed send
    loadMore, // older page; never rejects
    reload, // the latest page again, e.g. after status === "error"
  } = useMessages(channelId);

  const streams = useStreams(channelId); // live Agent Stream placeholders
  const { typingUserIds, startTyping, stopTyping } =
    useTypingIndicator(channelId);
  const { receipts, markAsRead } = useReadReceipts(channelId); // userId → last read id
  const presence = usePresence(); // Map<userId, "online" | "offline">
  const { results, search } = useMessageSearch(channelId);
  const { uploadAndSend, uploading, error: uploadError } = useUpload(channelId);
  const nameOf = useUserNames(); // (userId) => string | undefined
  // #endregion
  return null;
}
