# React API Reference

This reference describes the parts of `@kithwire/chat-react` below `<KithwireChannel>`: custom layouts, client methods, hooks, and components. It also explains send storage, logout, and SSR. For setup and `<KithwireChannel>` itself, see [React Web Integration](react-web-integration.md).

## Compose it yourself

### `ChatUI` with hooks

`ChatUI` is the stateless layout inside `<KithwireChannel>`. Use it to keep the standard design and supply your own data or callbacks.

```tsx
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
```

| Prop | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `channel` | `Channel` | Yes | — | The channel to show. |
| `messages` | `Message[]` | Yes | — | The messages, in display order. |
| `loading` | `boolean` | Yes | — | Shows the loading placeholder. |
| `currentUserId` | `string` | Yes | — | Aligns own messages and selects their read receipts. |
| `connectionState` | `ConnectionState` | Yes | — | Controls the `ConnectionStatus` banner. |
| `onSend` / `onLoadMore` | callbacks | Yes | — | Sends a message, or loads older history. |
| `typingUserIds` | `string[]` | No | `[]` | The user IDs for the typing indicator. |
| `readUpTo` | `number` | No | — | The highest own message ID that others read. Calculate it with `readByOthersUpTo`. |
| `onResend` | `(clientMsgId: string) => void` | No | — | Sends a failed message again. |
| `onBackClick` / `onHeaderActionClick` | `() => void` | No | — | Handles clicks on the header buttons. |
| `enableTypingIndicator` / `enableMessageGrouping` | `boolean` | No | `true` | Shows the typing indicator, or groups adjacent messages from one sender. |
| `className` | `string` | No | — | Extra CSS class for the root element. |

**Render props:** `renderChannelHeader`, `renderMessageInput`, `renderMessage`, `renderMessageContent`, `renderCustomSeparator`, `renderPlaceholderLoader`, `renderPlaceholderEmpty`, and `renderTypingIndicator`.

### Headless composition from hooks

For full control of the layout, combine the hooks with the UI primitives. Your code then decides when to mark messages as read and how to show errors. The example app has a complete version in [`chat-screen.tsx`](<../examples/web/app/(chat)/chat/[channelId]/chat-screen.tsx>).

```tsx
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
```

## Client methods

`ChatClient` has the same methods in React Web and React Native:

| Area | Methods |
|------|---------|
| Connection | `connect(userId)`, `disconnect()`, `connectionState`, `onConnectionStateChange(handler)` |
| Identity | `userId`, `identityEpoch`, `onIdentityReset(handler)` |
| Channels | `listChannels`, `getUnreadSummary`, `getChannel`, `createChannel`, `updateChannel`, `addParticipant`, `removeParticipant` |
| Messages | `sendMessage(channelId, params)` → `{ localMessage, promise }`, `updateMessage`, `deleteMessage`, `getMessages`, `searchMessages` |
| Real-time | `markAsRead(channelId, lastReadMsgId)`, `startTyping`, `stopTyping`, `streamMessage`, `endStream`, `sendCardAction` |
| Files | `requestUpload(channelId, { fileName, mimeType, fileSize })`, `sendFileMessage(channelId, { attachments, content? })` |
| Events | `onMessage`, `onMessageUpdated`, `onMessageDeleted`, `onTypingUpdate`, `onPresenceUpdate`, `onReadUpdate`, `onParticipantJoined` / `Left` / `Updated`, `onCardActioned`, `onStreamUpdated` / `Ended` / `Expired`, `onProtocolError`. Each returns an unsubscribe function. |

## Hooks reference

Call every hook inside `KithwireChatProvider`. When `userId`, `client`, or the session identity changes, all hook state resets synchronously, so one user never sees the data of another.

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
const { uploadAndSend, uploading, error: uploadError } = useUpload(channelId);
const nameOf = useUserNames(); // (userId) => string | undefined
```

| Hook | Key behavior |
|------|--------------|
| `useChannels(options?)` | Loads the signed-in user's paginated channel list (`GET /chat/v1/channels`) with last-message previews and unread counts (`0..99`, `99+` when capped), updates live over WebSocket, and resets on identity switch. Manual `refresh()` reloads the first page (silent reconciliation preserves up to 5 loaded pages), and `retry()` retries the last failed operation. Use `<KithwireChannelList>` for the drop-in UI. |
| `useTotalUnreadCount(options?)` | Loads `{ unreadChannels, unreadMessages, capped }` from `GET /chat/v1/channels/unread` and keeps it current across messages, reads, reconnects, and identity changes. |
| `useChannel(channelId)` | Tracks participants, `lastMessage`, and `unreadCount`, and refreshes on reconnect. `unreadCount` counts messages from others after the highest message that the user read on any device. A 403 or 404 error clears `channel` and sets `error`. |
| `useMessages(channelId)` | Returns the channel timeline: `confirmed` messages in ID order, then pending sends and Stream placeholders. `loadMore()` merges concurrent calls. It reports a failure in `error` and never rejects. |
| `useStreams(channelId)` | Returns only the live Agent Stream placeholders. `useMessages` already includes them. |
| `useTypingIndicator(channelId)` | Returns `typingUserIds` for the channel. `startTyping()` sends at most 1 frame per 3 s, and `stopTyping()` sends immediately. |
| `useReadReceipts(channelId)` | Returns a `Map<userId, number>` and `markAsRead(id)`, and reloads on reconnect. The helpers `readByOthersUpTo` and `newestReadableId` interpret this data. |
| `useChannelSender(messages, callbacks)` | Applies `onBeforeSendMessage`, `onMessageSent`, and `onSendFailed` with the same rules as `<KithwireChannel>`. |
| `usePresence()` | Returns one global `Map<userId, "online" \| "offline">`, built from the presence events that the client received. |
| `useMessageSearch(channelId)` | Searches the channel. A new search replaces the previous one, and the hook discards the old response. |
| `useUpload(channelId)` | Does the three-step S3 upload. The upload belongs to the current user and the mounted component. |
| `useUserNames()` | Returns a function that finds display names in the provider directory and in known profiles. |

## Components reference

| Component | Key props | Description |
|-----------|-----------|-------------|
| `KithwireChannel` | `channelId`, `onBack`, `renderHeader`, `renderComposer`, `readOnly` | Complete, connected conversation screen. |
| `ChatUI` | `channel`, `messages`, `loading`, `currentUserId`, `connectionState`, `onSend`, `onLoadMore` | Standard layout for data that you supply. |
| `ChatHeader` | `channel`, `onBackClick?`, `onHeaderActionClick?` | Title, participant count, Agent badge, and header actions. |
| `MessageContent` | `message`, `isOwn`, `senderIsAgent?` | Selects the correct view for a text, file, image, system, or custom message. Unknown types get a fallback. |
| `MessageInput` | `onSend`, `onTypingChange?`, `onAttach?`, `uploading?`, `disabled?` | Composer. Enter sends the message, and Shift+Enter adds a new line. |
| `InfiniteList` | `onLoadPrevious?`, `messageCount`, `children` | Scroll container. It keeps the scroll position when older messages load, and follows new messages at the bottom. |
| `ConnectionStatus` | `state` | Banner for the reconnecting, offline, and unauthorized states. |
| `DateSeparator` | `date` | Divider between local calendar days. |
| `TypingIndicatorBubble` | `userIds` | Localized typing indicator. |
| `ScrollToBottomButton` / `UnreadCount` | `visible`/`count`, `onClick` | Floating button that goes to the latest message, and an unread badge. |
| `Avatar` / `AgentBadge` | `name`, `url?`, `isAgent?` | Avatar that shows initials if it has no image, and the Agent label. |
| `ReasoningPanel` / `ActivityList` | `AgentRenderProps` | Default views for `agent.reasoning` and `agent.activity`. |
| `ActionCard` / `LinkPreviewCard` | `CardRenderProps` | Opt-in cards from `builtinCardRenderers`. |
| `Modal` / `FileViewer` / `ContextMenu` | `open`, `onClose`, `items` | Accessible overlays and an image preview. |
| `KithwireIcon` | `name: KithwireIconName` | Decorative stroke icon with `aria-hidden`. |
| `PlaceholderEmpty` / `PlaceholderLoading` | — | Placeholders for the empty and loading states. |

## Sends, storage, and logout

- **Durable send queue:** `sendMessage` shows the message immediately and keeps it until the gateway confirms or rejects it. A timeout, a disconnect, or expiry (`cache.staleThresholdMs`, default 24 h) also ends the send. On reconnect, the client sends unanswered messages in order before it reports `connected`. The pair `(channelId, clientMsgId)` prevents duplicates.
- **Storage scoping:** Each entry has a key that starts with `kithwire_queue_<canonicalOrigin>:<applicationId>:<userId>`. A client never reads or sends the queue of another user.
- **Logout cleanup:** `disconnect()` removes only the sends that this client instance made. When the user signs out, also clear the stored sends in `LocalStorageCacheAdapter`. Otherwise, the client sends those messages at the next login.

```tsx
async function logOut(userId: string) {
  await client.disconnect();
  // Kithwire has no logout call. Without this, a message the user wrote but the
  // gateway never answered is sent the next time they sign in on this browser.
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

<details>
<summary>Auth refusals, superseded requests, and exported error classes</summary>

- **Refusals:** After a 4001 or HTTP 401 error, the client calls `getToken` one more time. A second rejection, or an `AuthError` from `getToken`, sets the state to `unauthorized`. Pending sends then fail, and REST calls stay blocked until the next `connect()`.
- **Superseded requests:** A REST call that finishes after an identity change rejects with `RequestSupersededError`. `getMessages` also rejects with `RequestSupersededError` if the socket reconnects during the request. The hooks handle this and load the data again.
- **Re-exported error classes:** `AuthError`, `ProtocolError` (with `ErrorCodes`), `HttpResponseError`, `TimeoutError`, `ConnectionClosedError`, `NotConnectedError`, `RequestSupersededError`, `RequestCancelledError`, `SendExpiredError`, `StoredSendsDiscardedError`, `ChannelFullError`, `InvalidPayloadError`, `FrameDecodeError`, and `CardActionError`.

</details>

## Message collections & SSR

- **Collections:** The hooks subscribe to `createChannelMessages` and `createChannelStreams` with `useSyncExternalStore`. These collections come from `@kithwire/chat-core`, and React Native uses the same ones. Confirmed messages stay in ascending ID order, and a deleted message leaves no tombstone. On reconnect, the SDK reconciles the latest page and keeps edits and actions that arrived live.
- **SSR:** You can call `createKithwireClient` and construct `LocalStorageCacheAdapter` during SSR. Neither opens a socket or reads `window` before the provider mounts.
- **RSC:** `@kithwire/chat-react` is a `"use client"` entry. In Server Components, import the pure utilities `getMessageType`, `calcMessageGrouping`, `getCardActions`, and `isVisibleTo` from `@kithwire/chat-react/utils`.
