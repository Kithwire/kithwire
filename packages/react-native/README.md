# @kithwire/chat-react-native

This package is the React Native SDK for the Kithwire chat framework. It contains hooks, native components, and a factory for Fragments and Modules, the composition pattern of Sendbird UIKit.

```bash
npm install @kithwire/chat-react-native
```

## Quick Start

```tsx
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react-native";

// Your backend authenticates the person and returns a Kithwire session token it
// requested from the Admin API. This route is yours, not Kithwire's.
async function getSessionToken(): Promise<string> {
  const response = await fetch("https://api.example.com/chat-session", {
    method: "POST",
  });
  return (await response.json()).token;
}

// Create the client once, outside your components.
const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway root, with no path suffix
  getToken: getSessionToken,
});

export function ChatScreen(props: {
  userId: string;
  channelId: string;
  onBack: () => void;
}) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      {/* KithwireChannel fills its parent (flex: 1). */}
      <KithwireChannel channelId={props.channelId} onBack={props.onBack} />
    </KithwireChatProvider>
  );
}
```

`createKithwireClient({ url, getToken })` takes the origin of the gateway and a token function. A URL with a path, such as `/chat/v1`, throws at once. If your gateway is behind a path prefix, proxy the root paths `/chat/v1/*` and `/ws` to it, with upgrades.

`getToken` returns a Kithwire session token, which your backend requests from the Admin API. The client asks for a token once per user and keeps it. It asks again only when the gateway refuses the token or when another user connects.

`<KithwireChannel>` loads the channel and connects history, live messages, Agent Streams, typing, read receipts, retry, and the connection banner. If `platformServices` includes a file service, it also shows an attach button. It takes these props:

- Channel and layout: `channelId`, `onBack`, `modules`, `renderMessage`, and `enableMessageGrouping`.
- Behavior: `readOnly`, `cardRenderers`, `attachments`, `markAsRead`, and `focused`.
- Send callbacks: `onBeforeSendMessage`, `onMessageSent`, and `onSendFailed`.

If you write your own composer, `useChannelSender` gives it the same send callbacks.

In the entry file of your app, import `react-native-get-random-values` before any other module. For the full guide, read [`docs/react-native-integration.md`](../../docs/react-native-integration.md). [`examples/react-native`](../../examples/react-native) runs `<KithwireChannel>` and a screen built from the hooks.

## Compose it yourself

`KithwireChannel` is `createChatFragment()` plus the code that loads the channel. Use the fragment directly when you already hold the `Channel` or when you replace whole modules:

```tsx
// Once, outside your components. Any of Header, MessageList and Input.
const ChatFragment = createChatFragment({ Header: MyHeader });

function ChatScreen(props: { channelId: string; onBack: () => void }) {
  const { channel } = useChannel(props.channelId);
  if (!channel) return <Text>Loading…</Text>;
  return <ChatFragment channel={channel} onPressHeaderLeft={props.onBack} />;
}
```

For more control, build your screen from the hooks and the exported components: `DefaultChatHeader`, `DefaultMessageList`, `DefaultChatInput`, `MessageRenderer`, `TypingIndicator`, and `ConnectionStatusBanner`.

## Display names

The SDK never shows a user id as a name. To use names from your own directory, pass `resolveUserName={(userId) => name}` to `KithwireChatProvider`.

Without a resolver, the SDK shows the nickname from the messages that it received. If it knows no nickname, it shows `strings.UNKNOWN_USER` ("Someone"). `useUserNames()` gives your components the same lookup.

## Hooks

- `useKithwireChat()` — `client`, `connectionState`, `connectionError`, and `currentUser`.
- `useMessages(channelId)` — `messages`, `status`, `error`, `hasMore`, `loadingMore`, `sendMessage`, `resend`, `loadMore`, and `reload`.
- `useStreams(channelId)` — The live Agent Streams.
- `useChannel(channelId)` — `channel`, `loading`, `error`, and `reload`. The participants, capabilities, and last message of `channel` stay live.
- `useTypingIndicator(channelId)` — `typingUserIds`, `startTyping`, and `stopTyping`.
- `useReadReceipts(channelId)` — `receipts`, `markAsRead`, and `error`. To show read marks, use `readByOthersUpTo(receipts, currentUserId)` and `newestReadableId(messages, currentUserId)`.
- `usePresence()` — A map from `userId` to online or offline.
- `useConnectionState()` — The `ConnectionState`.
- `useMessageSearch(channelId)` — `search`, `results`, and `loading`.
- `useUpload(channelId)` — Presigns and posts uploads through the client. It refuses a file over 10 MiB before it reads the file.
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

The client stores unanswered sends in its `storage`, separately for each identity. The default storage is memory. To keep sends across app restarts, use `storage: new MMKVCacheAdapter(mmkv)`. The next start of the app for the same user then sends them again.

When a session ends, the client removes only its own sends. Kithwire has no logout call. To remove all unsent messages of a user, call `clearStoredSends(storage, { gatewayUrl, applicationId, userId })` after `client.disconnect()`.

A storage adapter that throws never fails a send. The client reports the error to `deps.reportError` and keeps that send in memory only.

`useKithwireChatContext().identityKey` names the active identity. Use it as a key for your own state that must end with the identity.

The package root exports the error classes of the client, so you do not need to import `@kithwire/chat-core`:

- Session and protocol: `AuthError`, `ProtocolError` (with `ErrorCodes`), and `FrameDecodeError`.
- REST: `HttpResponseError`, `InvalidPayloadError`, and `ChannelFullError`.
- Connection: `ConnectionClosedError`, `NotConnectedError`, and `TimeoutError`.
- Requests and sends: `RequestSupersededError`, `RequestCancelledError`, `SendExpiredError`, and `CardActionError`.

## Agents and cards

The Agent UI (reasoning, activity, and `AgentBadge`) follows `Participant.isAgent` of the sender, never message metadata. Card renderers receive this flag as `senderIsAgent` in `CardRenderProps`. If you render `MessageRenderer` or `CustomCardBubble` yourself, pass `senderIsAgent` to it.

To register custom cards, pass `cardRenderers` to `KithwireChatProvider` or to one `KithwireChannel`. The SDK's own renderers (link preview, action card, and Agent Input) are opt-in through `builtinCardRenderers`.

## Message cache

`MessageCache` is a separate utility that you create yourself: `new MessageCache(storage, options.cache, onCorrupt)`. Its limits come from its own constructor, with defaults of 200 messages per channel and 100 channels. The channel limit includes channels from earlier runs. The cache reports and discards each entry that it cannot read.

## Platform services

Pass `platformServices` to `KithwireChatProvider` to add file selection, clipboard, media, and notifications. `createNativeFileService()` and the related factories use optional native modules, which load on first use.

A picker resolves `{ status: "picked", file }` or `{ status: "cancelled" }`. If its native module is missing, it rejects with `NativeModuleUnavailableError`.

Metro can bundle the app without an optional module only when `transformer.allowOptionalDependencies` is on. This is the default in `@react-native/metro-config`.

## Theming

The default is the [Standard theme](../../docs/design/standard-theme.md), which has a light and a dark mode. `KithwireChatProvider` and `ThemeProvider` accept `appearance`: `"light"` (default), `"dark"`, or `"system"`, which follows the device.

To replace the whole theme, pass `theme`. Its value can be one of these:

- `StandardThemes.light` or `StandardThemes.dark`.
- `createStandardTheme({ appearance: "dark", overrides: { palette: { primary: "#FF3B30" } } })`, which deep-merges your overrides into the Standard theme.

The palette has these roles:

- Surfaces and text: `primary`, `background`, `surface`, `text`, and `textMuted`.
- Edges: `border` for decorative outlines, `controlBorder` for the edge of each control (3:1 contrast), and `focus`.
- Bubbles: `bubbleIncoming`, `bubbleOutgoing`, and `bubbleOutgoingText`.
- Status: `error`, `success`, and `warning`. The offline and reconnect banner uses `warning`.

If you override a role, you must check its contrast yourself. `docs/design/contrast-results.md` lists the color pairs that the Standard theme passes.
