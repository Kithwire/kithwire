# @kithwire/chat-react

This package is the React web SDK for the Kithwire chat framework. It contains a client factory, a connected channel component, hooks over the controllers in `@kithwire/chat-core`, and components with plain, low-specificity CSS.

```bash
npm install @kithwire/chat-react
```

## Quick Start

```tsx
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react";
import "@kithwire/chat-react/styles.css";

// Your backend authenticates the person and returns a Kithwire session token it
// requested from the Admin API. This route is yours, not Kithwire's.
async function getSessionToken(): Promise<string> {
  const response = await fetch("/api/chat-session", { method: "POST" });
  return (await response.json()).token;
}

// Create the client once, outside your components.
const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway root, with no path suffix
  getToken: getSessionToken,
});

export function Chat(props: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      {/* KithwireChannel fills its container: give that a height. */}
      <div style={{ height: 600 }}>
        <KithwireChannel channelId={props.channelId} />
      </div>
    </KithwireChatProvider>
  );
}
```

`createKithwireClient({ url, getToken })` takes the origin of the gateway and a token function. A URL with a path, such as `/chat/v1`, throws at once. If your gateway is behind a path prefix, proxy the root paths `/chat/v1/*` and `/ws` to it, with upgrades.

`getToken` returns a Kithwire session token, which your backend requests from the Admin API. The client asks for a token once per user and keeps it. It asks again only when the gateway refuses the token or when another user connects.

`<KithwireChannel>` loads the channel and connects every feature: history, live messages, Agent Streams, typing, read receipts, uploads, retry, and the connection banner. It takes these props:

- Channel and layout: `channelId`, `onBack`, `renderHeader`, `renderComposer`, and `className`.
- Behavior: `readOnly`, `cardRenderers`, `attachments`, and `markAsRead`.
- Send callbacks: `onBeforeSendMessage`, `onMessageSent`, and `onSendFailed`.

If you write your own composer, `useChannelSender` gives it the same send callbacks.

For the full guide, read [`docs/react-web-integration.md`](../../docs/react-web-integration.md). [`examples/web`](../../examples/web) runs `<KithwireChannel>` and the custom layout below.

## Compose it yourself

`ChatUI` draws the same layout from data that you supply through the hooks. You connect typing, read marks, and uploads yourself, with `useTypingIndicator`, `useReadReceipts`, and `useUpload`.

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
      renderChannelHeader={({ channel }) => <h2>{channel.type}</h2>}
    />
  );
}
```

To replace parts of the layout, pass `renderMessage`, `renderMessageContent`, `renderMessageInput`, `renderTypingIndicator`, or `renderCustomSeparator`. `ChatUI` also accepts your own placeholders.

## Display names

The SDK never shows a user id as a name. To use names from your own directory, pass `resolveUserName={(userId) => name}` to `KithwireChatProvider`.

Without a resolver, the SDK shows the nickname from the messages that it received. If it knows no nickname, it shows `strings.UNKNOWN_USER` ("Someone"). `useUserNames()` gives your components the same lookup.

## Theming

Import `@kithwire/chat-react/styles.css` once. This file is mandatory: it holds the token defaults, and the components have no fallback colors.

Components read their colors from `--color-kithwire-*` CSS custom properties. On `KithwireChatProvider`, set `appearance="light" | "dark" | "system"` to select the mode of the [Standard theme](../../docs/design/standard-theme.md).

To change a color, pass `theme={{ "--color-kithwire-primary": "#FF3B30" }}` to the provider, or set the variable in your own stylesheet. Component rules use `:where(...)`, so any selector of yours overrides them.

## Hooks

- `useKithwireChat()` — `client`, `connectionState`, `connectionError`, and `currentUser`.
- `useMessages(channelId)` — `messages`, `status` (`loading` / `ready` / `error`), `error`, `hasMore`, `loadingMore`, `sendMessage`, `resend`, `loadMore`, and `reload`. Events from other channels never enter this state.
- `useStreams(channelId)` — The live Agent Streams. The hook clears them in every connection state except `connected`.
- `useChannel(channelId)` — `channel`, `loading`, `error`, and `reload`. The participants, capabilities, and last message of `channel` stay live.
- `useTypingIndicator(channelId)` — `typingUserIds`, `startTyping`, and `stopTyping`.
- `useReadReceipts(channelId)` — `receipts`, `markAsRead`, and `error`. To show read marks, use `readByOthersUpTo(receipts, currentUserId)` and `newestReadableId(messages, currentUserId)`.
- `usePresence()` — A map from `userId` to online or offline.
- `useConnectionState()` — The `ConnectionState`.
- `useMessageSearch(channelId)` — `search`, `results`, and `loading`. Only the latest query updates `results`.
- `useUpload(channelId)` — `uploadAndSend`, which calls `client.requestUpload` and `client.sendFileMessage`.
- `useUserNames()` — A function `(userId) => string | undefined`.

The gateway's channel routes return no unread count, so `useChannel` calculates `unreadCount` itself. It counts messages from others that arrive while the channel is loaded. The count starts after the user's highest read on any device.

All hook data belongs to the active identity. An identity ends in one of these cases:

- The provider gets another `userId` or `client`.
- The client connects another identity.
- The gateway refuses the session permanently.

In that same render, the hooks drop everything that they hold:

- Messages, Streams, typing, receipts, and the channel.
- Presence, search results, learned names, and re-signed attachment URLs.
- An upload in progress.

The hooks then load the data of the next identity or show its error. After a permanent refusal, they report `AuthError` and send nothing to the gateway. They load again when `client.connect()` signs a user in.

An upload also stops when its component unmounts. In both cases, the SDK sends no more requests for that upload, and `uploadAndSend` resolves `null`.

## Sends and logout

The client stores unanswered sends in its `storage`, separately for each identity. The default storage is memory. To keep sends across page reloads, use `storage: new LocalStorageCacheAdapter()`. The next run, or another tab of the same user, then sends them again.

When a session ends, the client removes only its own sends. Kithwire has no logout call. To remove all unsent messages of a user, call `clearStoredSends(storage, { gatewayUrl, applicationId, userId })` after `client.disconnect()`.

`LocalStorageCacheAdapter` never throws. If `localStorage` is full or disabled, it reports the error to `onError` and keeps the sends in memory. The client still sends them, but a page reload loses them.

`useKithwireChatContext().identityKey` names the active identity. Use it as a key for your own state that must end with the identity.

The package root exports the error classes of the client, so you do not need to import `@kithwire/chat-core`:

- Session and protocol: `AuthError`, `ProtocolError` (with `ErrorCodes`), and `FrameDecodeError`.
- REST: `HttpResponseError`, `InvalidPayloadError`, and `ChannelFullError`.
- Connection: `ConnectionClosedError`, `NotConnectedError`, and `TimeoutError`.
- Requests and sends: `RequestSupersededError`, `RequestCancelledError`, `SendExpiredError`, and `CardActionError`.

## Agents and cards

The Agent UI (reasoning, activity, and `AgentBadge`) follows `Participant.isAgent` of the sender, never message metadata. Card renderers receive this flag as `senderIsAgent` in `CardRenderProps`. If you render `MessageContent` yourself, pass `senderIsAgent` to it.

To register custom cards, pass `cardRenderers` to `KithwireChatProvider` or to one `KithwireChannel`. The SDK's own renderers (link preview, action card, and Agent Input) are opt-in through `builtinCardRenderers`.
