# React Native API Reference

This reference describes the parts of `@kithwire/chat-react-native` below `<KithwireChannel>`: the fragment, its modules, and the hooks. It also explains send storage, logout, and `MessageCache`. For setup and `<KithwireChannel>` itself, see [React Native Integration](react-native-integration.md).

## Compose it yourself

### The fragment

`createChatFragment()` builds the connected component inside `<KithwireChannel>`. Use it for a screen that already has a `Channel` object. Create the fragment once, outside your components.

```tsx
// Create the fragment once, outside your components.
const ChatFragment = createChatFragment();

function FragmentScreen(props: { channelId: string; onBack: () => void }) {
  const { channel, error } = useChannel(props.channelId);
  if (error) return <Text>This conversation can't be shown</Text>;
  if (!channel) return <Text>Loading…</Text>;
  return <ChatFragment channel={channel} onPressHeaderLeft={props.onBack} />;
}
```

### Module contracts

A fragment has three modules, and you can replace each one. Pass `{ Header, MessageList, Input }` to `<KithwireChannel modules={...}>` or to `createChatFragment(modules)`. To reuse a default module, import `DefaultChatHeader`, `DefaultMessageList`, or `DefaultChatInput`.

| Module | Props (`*` required) |
|--------|----------------------|
| `Header` | `ChatHeaderProps`: `channel*`, `onPressLeft`, `onPressRight` |
| `MessageList` | `ChatMessageListProps`: `messages*`, `loading*`, `onLoadMore*`, `currentUserId*`, `renderMessage`, `enableMessageGrouping`, `agentIds`, `error`, `onRetry`, `readUpTo`, `onResend` |
| `Input` | `ChatInputProps`: `onSend*`, `onTypingChange`, `onAttach`, `uploading`, `disabled`, `replyTo`, `onCancelReply`, `edit` |

### Headless composition from hooks

For full control of the screen, combine the hooks with the UI primitives. Your code then decides when to mark messages as read. The example app has a complete version in [`ChatScreen.tsx`](../examples/react-native/src/screens/ChatScreen.tsx).

```tsx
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
```

## Hooks reference

Call every hook inside `KithwireChatProvider`. An app that needs only the connection can use `ChatProvider` instead. When the user or session identity changes, all hook state resets synchronously, so one user never sees the data of another.

```tsx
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
const { uploadAndSend, uploading, failure } = useUpload(channelId);
const nameOf = useUserNames(); // (userId) => string | undefined

const theme = useTheme(); // theme.palette.primary, theme.typography.fontFamily
const strings = useLocalization(); // strings.SEND_BUTTON, strings.UNKNOWN_USER
const services = usePlatformServices(); // null unless the provider was given them
```

| Hook | Key behavior |
|------|--------------|
| `useChannels(options?)` | Loads the signed-in user's paginated channel list (`GET /chat/v1/channels`) with last-message previews and unread counts (`0..99`, `99+` when capped), updates live over WebSocket, and resets on identity switch. Manual `refresh()` reloads the first page (silent reconciliation preserves up to 5 loaded pages), and `retry()` retries the last failed operation. Use `<KithwireChannelList>` for the drop-in `FlatList` UI. |
| `useTotalUnreadCount(options?)` | Loads `{ unreadChannels, unreadMessages, capped }` from `GET /chat/v1/channels/unread` and keeps it current across messages, reads, reconnects, and identity changes. |
| `useChannel(channelId)` | Tracks participants, capabilities, `lastMessage`, and `unreadCount`, and refreshes on reconnect. A 403 or 404 error clears `channel` and sets `error`. |
| `useMessages(channelId)` | Returns the timeline from `createChannelMessages` in `@kithwire/chat-core`: confirmed messages in ID order, then pending sends and Stream placeholders. `loadMore()` merges concurrent calls and never rejects. |
| `useStreams(channelId)` | Returns only the live Agent Stream placeholders. `useMessages` already includes them. |
| `useTypingIndicator(channelId)` | Returns `typingUserIds` for the channel. `startTyping()` sends at most 1 frame per 3 s, and `stopTyping()` sends immediately. |
| `useReadReceipts(channelId)` | Returns a `Map<userId, number>` and `markAsRead(id)`, and reloads on reconnect. |
| `useChannelSender(messages, callbacks)` | Applies `onBeforeSendMessage`, `onMessageSent`, and `onSendFailed`. It sends nothing for a user who is no longer signed in. |
| `usePresence()` | Returns one global `Map<userId, "online" \| "offline">`. |
| `useMessageSearch(channelId)` | Searches the channel. A new search replaces the previous one, and the hook discards the old response. |
| `useUpload(channelId)` | Does the three-step upload, with a limit of 10 MiB per file. The upload belongs to the current user and the mounted component. |
| `useTheme()`, `useLocalization()`, `usePlatformServices()`, `useUserNames()` | Return the matching values from the provider. |

## Sends, storage, and logout

- **Durable send queue:** The client keeps unanswered sends in `storage`. Each key starts with `kithwire_queue_<canonicalOrigin>:<applicationId>:<userId>`. `MMKVCacheAdapter` keeps sends when the app restarts, but `MemoryCacheAdapter` keeps them only across reconnects. On reconnect, the client sends them in order before it reports `connected`.
- **Logout cleanup:** `disconnect()` removes only the sends that this client instance made. When the user signs out, also clear the stored sends. Otherwise, the client sends those messages at the next login.

```tsx
async function logOut(userId: string) {
  await client.disconnect();
  // Kithwire has no logout call. Without this, a message the user wrote but the
  // gateway never answered is sent the next time they sign in on this device.
  clearStoredSends(storage, {
    gatewayUrl: "https://chat.example.com",
    applicationId: "support", // the same value the client was created with
    userId,
  });
}
```

- **Identity resets:** SDK hooks reset themselves. Subscribe to `onIdentityReset` only for state that your app keeps outside them.

```tsx
function followIdentity(client: ChatClient) {
  return client.onIdentityReset((reason) => {
    // "switched": connect() named another user. "unauthorized": the gateway
    // refused the session for good. "signed_in": connect() after a refusal.
    if (reason === "unauthorized") showSignIn();
    else reloadMyOwnChatState();
  });
}
```

### Message cache

The SDK does not store message history by default. To keep a bounded local copy, create a `new MessageCache(storage, cacheOptions, onCorrupt)`. The default bounds are 200 messages per channel and 100 channels.

The cache uses `clientMsgId` and `id` to prevent duplicates. If the cache and the client share one `storage`, the client clears the cached messages when the user changes or the data expires.

<details>
<summary>Auth refusals, superseded requests, and exported error classes</summary>

- **Refusals:** After a 4001 or HTTP 401 error, the client calls `getToken` one more time. A second rejection, or an `AuthError` from `getToken`, sets the state to `unauthorized`. Pending sends then fail, and REST calls stay blocked until the next `connect()`.
- **Superseded requests:** A REST call that finishes after an identity change rejects with `RequestSupersededError`. `getMessages` also rejects with `RequestSupersededError` if the socket reconnects during the request.
- **Re-exported error classes:** `AuthError`, `ProtocolError` (`ErrorCodes`), `HttpResponseError`, `TimeoutError`, `ConnectionClosedError`, `NotConnectedError`, `RequestSupersededError`, `RequestCancelledError`, `SendExpiredError`, `StoredSendsDiscardedError`, `ChannelFullError`, `InvalidPayloadError`, `FrameDecodeError`, and `CardActionError`.

</details>
