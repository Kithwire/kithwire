# React Native Integration

`@kithwire/chat-react-native` adds real-time chat, attachments, AI Agent Streams, and Action Cards to iOS and Android apps. This guide takes you from installation to a themed, localized conversation. For custom layouts, module contracts, hooks, and offline storage, see the [React Native API reference](react-native-reference.md).

> **Runnable example:** [`examples/react-native/`](../examples/react-native/) shows one conversation in two ways: with `<KithwireChannel>` and with the hooks. Run `pnpm example:rn:ios` to start it. The command `pnpm typecheck` compiles every TypeScript block in this guide.

## Installation

Install `@kithwire/chat-react-native` from npm. It requires `react >=18.0.0` and `react-native >=0.76.0`, and ships compiled ESM, CJS, TypeScript declarations, and a `"react-native"` source entry for Metro.

```bash
npm install @kithwire/chat-react-native
# or: pnpm add @kithwire/chat-react-native
```

### Required polyfill: `react-native-get-random-values`

The SDK creates message IDs with `uuid.v4()`, which needs `crypto.getRandomValues()`. React Native does not supply that function, so your app must.

1. Install the polyfill in your app.
2. Put `import "react-native-get-random-values";` on the **first line** of `index.js`, before any import of `@kithwire/chat-react-native`.

```bash
# In your host app
yarn add react-native-get-random-values   # or npm/pnpm
cd ios && pod install && cd -
```

### Optional native modules

Each platform service loads its native module on demand with `try { require(...) }`. For this to work, Metro must have `transformer.allowOptionalDependencies` enabled, which is the default in `@react-native/metro-config`. If you disable it, install every module in [Platform services and uploads](#platform-services-and-uploads).

## Quick start

1. Create one client outside React.
2. Wrap your screen in `KithwireChatProvider`.
3. Mount `<KithwireChannel>` with the ID of a channel.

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

That is a complete chat screen. `<KithwireChannel>` supplies the header, message history, live messages, Agent Streams, typing indicators, and read receipts. It also handles send retries and the connection banner. To enable attachments, pass `platformServices` with a `file` service to the provider.

**Backend responsibilities**

Your server owns users, channels, and sessions. Use [`@kithwire/server`](server-sdk.md) or call the Admin API directly. Never put an API key in a mobile app.

- **Users:** Upsert each user with `PUT /admin/v1/applications/:app/users/:userId`, and set a `nickname`.
- **Channels:** Create channels on your server and manage membership. Clients list their authorized channels and unread counts with `<KithwireChannelList>`, `useChannels()`, and `useTotalUnreadCount()`, or your app can pass specific channel IDs directly (and deny `channel.list` in Application policy to disable client-side discovery).
- **Sessions:** Create short-lived session tokens with `POST /admin/v1/applications/:app/users/:userId/session-tokens`. The endpoint that `getToken` calls returns them.

## Client and provider

### `createKithwireClient`

Create the client once, at module scope. Pass `MMKVCacheAdapter` to keep unanswered sends when the app restarts.

```tsx
// `mmkv` is an MMKV instance: `new MMKV()` from react-native-mmkv.
const storage = new MMKVCacheAdapter(mmkv);

const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: getSessionToken,
  // Unanswered sends survive an app restart and are sent by the next launch.
  storage,
  // Only when one app signs users in to several Applications.
  applicationId: "support",
  timeouts: { connectMs: 10_000, sendMs: 5_000, streamIdleMs: 60_000 },
  // What has no caller to reject, such as a storage call that threw. Without
  // it such an error is rethrown as an uncaught error.
  deps: { reportError: reportToCrashlytics },
});
```

| Option | Type | Description |
|--------|------|-------------|
| `url` | `string` | The gateway origin, such as `https://chat.example.com`. A path, a query, a fragment, or a `ws://` scheme causes a `TypeError`. |
| `getToken` | `() => string \| Promise<string>` | Returns the session token of the user. The client calls it once per user, and again if the gateway rejects the token or the user changes. Throw `AuthError` if the user signed out. |
| `storage` | `CacheStorage` | Holds unanswered sends. The default, `MemoryCacheAdapter`, loses them when the app restarts. Pass `new MMKVCacheAdapter(mmkv)` to keep them. |
| `applicationId` | `string` | Keeps stored sends apart when one app signs users in to more than one Application. |
| `timeouts` | `{ connectMs?, sendMs?, streamIdleMs? }` | Time limits in milliseconds. The defaults are `10_000`, `5_000`, and `60_000`. |
| `cache` | `{ staleThresholdMs?, maxMessagesPerChannel?, maxChannels? }` | Sets the maximum age of an unanswered send (default 24 h) and the bounds of [`MessageCache`](react-native-reference.md#message-cache). |
| `deps` | `Partial<ClientDeps>` | Replaces the clock, timers, IDs, `fetch`, or `reportError`. |

`ChatClient` has the same methods in React Web and React Native. See [Client methods](react-web-reference.md#client-methods).

### `KithwireChatProvider`

The provider connects the client for `userId` when it mounts and disconnects when it unmounts. Child components read the theme, strings, card renderers, user names, and platform services from it.

```tsx
// Defined outside the component: a new function identity re-renders every name.
const resolveUserName = (userId: string) => directory.get(userId)?.name;

function ChatRoot(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider
      client={client}
      userId={props.userId}
      resolveUserName={resolveUserName}
      cardRenderers={builtinCardRenderers}
      platformServices={platformServices}
      appearance="system"
      strings={{ MESSAGE_INPUT_PLACEHOLDER: "Write a reply" }}
    >
      {props.children}
    </KithwireChatProvider>
  );
}
```

| Prop | Type | Description |
|------|------|-------------|
| `client`, `userId` | required | The client, and the user that it connects. When the user changes, all state resets synchronously. |
| `resolveUserName` | `(userId: string) => string \| null \| undefined` | Returns the display name for a user ID. Keep the function reference stable. |
| `cardRenderers` | `Record<string, CardRenderer>` | Renderers for custom cards and for Agent reasoning and activity. |
| `platformServices` | `PlatformServices` | Native adapters for files, clipboard, media, and notifications. |
| `appearance` | `"light" \| "dark" \| "system"` | Selects the [Standard theme](design/standard-theme.md) palette. The default is `"light"`. `"system"` follows the device theme. |
| `theme` | `ChatTheme` | A complete theme object. It overrides `appearance`. |
| `strings` | `Partial<ChatStringSet>` | Replaces UI text and accessibility labels. |
| `timeouts`, `cache` | Client options | Memoize these objects. A new object reference causes a reconnect. |

## `<KithwireChannel>`

`<KithwireChannel>` is a complete, connected conversation view. It fills its parent with `flex: 1`.

The view includes a `SafeAreaView` and a `KeyboardAvoidingView`. If your screen already supplies them, pass `useSafeArea={false}` and `avoidKeyboard={false}`. For a screen that applies its own insets, see [`ConnectedChatScreen.tsx`](../examples/react-native/src/screens/ConnectedChatScreen.tsx).

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `channelId` | `string` | — | Required. The channel UUID. |
| `onBack` | `() => void` | — | Shows a back button in the header and handles its press. |
| `modules` | `Partial<ChatModule>` | built-ins | Replaces `Header`, `MessageList`, or `Input`. Keep the component references stable. |
| `cardRenderers` | `Record<string, CardRenderer>` | — | Adds or replaces card renderers for this channel only. |
| `renderMessage` | `(props: MessageRenderProps) => ReactNode` | `MessageRenderer` | Replaces the message row. |
| `enableMessageGrouping` | `boolean` | `true` | Groups adjacent messages from one sender. |
| `readOnly` | `boolean` | `false` | Hides the composer. |
| `onBeforeSendMessage` / `onMessageSent` / `onSendFailed` | callbacks | — | Changes a text message before the send, or reports its result. If the user or channel changes before `onBeforeSendMessage` resolves, the SDK does not send the message. |
| `attachments` | `boolean` | `true` | Shows the attach button if the provider has `platformServices.file`. |
| `markAsRead` | `boolean` | `true` | Marks visible incoming messages as read while the app is active and the screen has focus. |
| `focused` | `boolean` | `true` | Tells the view that its screen has focus. In React Navigation, pass `useIsFocused()` so that a hidden screen does not mark messages as read. |

This example replaces the header, adds metadata to each message, and logs failed sends:

```tsx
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
```

For the fragment, the module contracts, and layouts built from hooks, see [Compose it yourself](react-native-reference.md#compose-it-yourself).

## Display names

The UI never shows a raw user ID. The SDK checks these sources in order and uses the first match:

1. The result of `resolveUserName(userId)` on `KithwireChatProvider`.
2. The `nickname` from the channel participants or from a WebSocket sender profile.
3. The string `strings.UNKNOWN_USER`, which is `"Someone"` by default.

If another user has the name `"You"`, the UI shows `strings.NAMED_LIKE_YOU(name)` to prevent confusion.

Custom components can read the same names with `useUserNames()`:

```tsx
function SenderName({ userId }: { userId: string }) {
  const nameOf = useUserNames();
  // undefined when nobody knows a name: show your own stand-in, not the id.
  return <Text>{nameOf(userId) ?? "Someone"}</Text>;
}
```

## Custom cards

A custom card is a message with a `customType` that your app defines. Register one renderer for each type, outside your component tree. Always include plain-text `content`, because clients without a renderer for that type show it instead.

The SDK also supplies `LinkPreviewCard` and `ActionCard`. Spread `builtinCardRenderers` to enable them. `ActionCard` handles the types `action_card`, `action`, and `agent.input`.

```tsx
function RefundRequestCard({
  metadata,
  content,
  actions,
  currentUserId,
  senderIsAgent,
  onAction,
}: CardRenderProps) {
  const [error, setError] = useState<string | null>(null);
  const nameOf = useUserNames();
  const latest = actions[actions.length - 1];
  return (
    <View style={{ padding: 12 }}>
      <Text style={{ fontWeight: "600" }}>
        {typeof metadata.title === "string" ? metadata.title : content}
      </Text>
      {senderIsAgent && <Text>Suggested by an agent</Text>}
      <Text>{typeof metadata.body === "string" ? metadata.body : ""}</Text>
      <Pressable
        accessibilityRole="button"
        disabled={latest !== undefined}
        onPress={() =>
          onAction("approve").catch((e: Error) => setError(e.message))
        }
      >
        <Text>Approve</Text>
      </Pressable>
      {latest && (
        <Text>
          {latest.userId === currentUserId
            ? "You"
            : (nameOf(latest.userId) ?? "Someone")}{" "}
          answered: {latest.action}
        </Text>
      )}
      {error && <Text accessibilityRole="alert">{error}</Text>}
    </View>
  );
}

// Outside the component, so the map keeps its identity between renders.
const cardRenderers = {
  ...builtinCardRenderers, // link previews, action cards, Agent Input
  refund_request: RefundRequestCard,
};

function ChatRoot(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider
      client={client}
      userId={props.userId}
      cardRenderers={cardRenderers}
    >
      {props.children}
    </KithwireChatProvider>
  );
}
```

- **Answers and errors:** `onAction` sends a Card Action, and the gateway records it in the read-only `metadata._actions`. The client does not queue Card Actions offline. The promise rejects with `CardActionError` (`not_sent`), `NotConnectedError`, `TimeoutError`, or `ProtocolError`.
- **`visible_to` hint:** `metadata.visible_to` is a display hint, not access control. In a custom `renderMessage`, apply the filter yourself with `isVisibleTo(message, currentUserId)`.
- **Programmatic registry:** `CardRegistry` lets you add and look up renderers in code.

```tsx
const registry = CardRegistry.fromMap({ refund_request: RefundRequestCard });
registry.register("order_summary", RefundRequestCard);
registry.has("refund_request"); // true
registry.get("refund_request"); // the renderer
// A second argument is a registry to fall back to for unregistered types.
const scoped = CardRegistry.fromMap(
  { order_summary: RefundRequestCard },
  registry,
);
```

## Agent Streams

An Agent is a participant with `Participant.isAgent` set. During a turn, it sends temporary `stream.updated` snapshots of its `text`, `reasoning`, and `activity`. `useMessages` returns them as one live placeholder in the message list.

To complete the turn, the Agent sends one durable Message with the same `clientMsgId`. That Message replaces the placeholder in the same position. See [Driving a Stream](react-web-integration.md#driving-a-stream) and [AI Agents & Streams](eve-integration.md).

To watch the full lifecycle, open a channel in the simulator. Then run `pnpm example:stream-demo` against the local gateway.

Two reserved keys in `cardRenderers` replace the default Agent panels. `AGENT_REASONING_KEY` (`"agent.reasoning"`) replaces `ReasoningPanel`, and `AGENT_ACTIVITY_KEY` (`"agent.activity"`) replaces `ActivityList`:

```tsx
const withAgentRenderers = {
  refund_request: RefundRequestCard, // an ordinary custom card
  // "agent.reasoning": `content` is the reasoning text.
  [AGENT_REASONING_KEY]: ({ content, message }: CardRenderProps) => (
    <Text style={{ opacity: message.sendingStatus === "pending" ? 0.7 : 1 }}>
      {content}
    </Text>
  ),
  // "agent.activity": `metadata.activity` is the parsed item list.
  [AGENT_ACTIVITY_KEY]: ({ metadata }: CardRenderProps) => (
    <View>
      {(metadata.activity as StreamActivityItem[]).map((item) => (
        <Text key={item.id}>
          {item.status}: {item.label}
        </Text>
      ))}
    </View>
  ),
};
```

## Theming and localization

### Theming

`createStandardTheme` merges your overrides into `StandardThemes.light` or `.dark`, so you name only the values that change. [Theming & tokens](design/standard-theme.md) lists the 17 palette tokens and the scales for typography, spacing, and radius.

```tsx
// Deep-merged over the chosen appearance: name only what you change.
const theme = createStandardTheme({
  appearance: "light",
  overrides: {
    palette: {
      primary: "#FF3B30",
      bubbleOutgoing: "#FF3B30",
      background: "#FAFAFA",
    },
    typography: {
      fontFamily: "Inter",
      fontSize: { large: 18 },
    },
  },
});

function ThemedChat(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId} theme={theme}>
      {props.children}
    </KithwireChatProvider>
  );
}
```

### Localization

Pass the strings that you want to replace to `strings` on `KithwireChatProvider`. [`localization/types.ts`](../packages/react-native/src/localization/types.ts) defines every key of `ChatStringSet`.

```tsx
const spanish: Partial<ChatStringSet> = {
  MESSAGE_INPUT_PLACEHOLDER: "Escribe un mensaje…",
  SEND_BUTTON: "Enviar",
  NO_MESSAGES: "No hay mensajes",
  UNKNOWN_USER: "Alguien",
  // `names` holds the names that are known; `count` is how many are typing.
  TYPING_INDICATOR: (names, count) =>
    count === 1
      ? `${names[0] ?? "Alguien"} está escribiendo…`
      : `${count} personas están escribiendo…`,
};

function SpanishChat(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider
      client={client}
      userId={props.userId}
      strings={spanish}
    >
      {props.children}
    </KithwireChatProvider>
  );
}
```

## Platform services and uploads

Platform services connect the SDK to native modules. Pass only the services that your app needs to `KithwireChatProvider`:

```tsx
const platformServices: PlatformServices = {
  // With a file service, <KithwireChannel> shows its attach button.
  file: createNativeFileService(),
  clipboard: createNativeClipboardService(),
  media: createNativeMediaService(),
  notification: createNativeNotificationService(),
};
```

| Service | Methods | Native packages (`createNative*Service`) |
|---------|---------|------------------------------------------|
| `file` | `pickImage()`, `pickDocument()`, `downloadFile(url)` (`http(s)` only) | `react-native-image-picker`, `@react-native-documents/picker` |
| `clipboard` | `setString(text)`, `getString()` | `@react-native-clipboard/clipboard` |
| `media` | `compressImage(uri, opts)`, `getVideoThumbnail(uri)` | `react-native-image-resizer`, `react-native-create-thumbnail` |
| `notification` | `showLocalNotification(title, body)` | `@notifee/react-native` |

For a custom composer, use `useUpload(channelId)`. It returns `uploading`, a localized `error`, and the cause in `failure` (`"too_large" | "size_changed" | "failed"`):

```tsx
function AttachButton({ channelId }: { channelId: string }) {
  const services = usePlatformServices();
  const { uploadAndSend, uploading, error } = useUpload(channelId);
  const files = services?.file;
  if (!files) return null;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={uploading}
      onPress={async () => {
        const picked = await files.pickDocument();
        // Resolves the stored Message, or null when the upload failed.
        if (picked.status === "picked") await uploadAndSend(picked.file);
      }}
    >
      <Text>{uploading ? "Uploading…" : (error ?? "Attach")}</Text>
    </Pressable>
  );
}
```

> **10 MiB in-memory limit:** `useUpload` reads the full file into memory, so it rejects a file over 10 MiB before the read. The gateway accepts more: 25 MiB for images and documents, and 100 MiB for videos. For larger files, use a native streaming uploader between `client.requestUpload` and `client.sendFileMessage` for the HTTP PUT. See [File uploads](react-web-integration.md#file-uploads).

## Push notifications

Kithwire pushes new Messages through your Firebase project to Users who have no open connection. After sign-in, register the FCM token of the device. Before sign-out, unregister it. `parseKithwirePush` reads the data of a push, and returns `null` for a push that Kithwire did not send.

```tsx
export async function registerForPush(token: string) {
  await client.registerPushDevice({
    token,
    platform: Platform.OS === "ios" ? "ios" : "android",
  });
}

export function onPush(data: Record<string, unknown>, signedInUserId: string) {
  const push = parseKithwirePush(data);
  if (push?.channelId && push.userId === signedInUserId)
    openChannel(push.channelId);
}
```

Your app must also disconnect in the background. For the Firebase setup and the full steps, see [Push notifications](push-notifications.md).

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `crypto.getRandomValues() not supported` | The polyfill loads too late or not at all. Import `react-native-get-random-values` on line 1 of `index.js`. |
| `"Unable to resolve module @react-native-clipboard/clipboard"` | Metro treats an optional module as required. Enable `transformer.allowOptionalDependencies` in the Metro config. |
| `"Kithwire gateway URL … has the path …"` | The `url` option accepts only the gateway origin, such as `https://chat.example.com`. Remove the path. |
| No attach button in composer | The provider has no file service. Pass `platformServices.file` to `KithwireChatProvider` and keep `attachments={true}`. |
| Sender shows `"Someone"` | The SDK found no name. Pass `resolveUserName`, or set a `nickname` for each user on the server. |
| Android crash when system font scale changes (`react-navigation`) | In `MainActivity`, set `supportFragmentManager.fragmentFactory = RNScreensFragmentFactory()` before `super.onCreate`. This requires `react-native-screens ^4.24.0`. See [`MainActivity.kt`](../examples/react-native/android/app/src/main/java/com/exampleapp/MainActivity.kt). |
| Session enters `unauthorized` | Two 4001 or 401 rejections in a row end the session. Make sure that `getToken` returns a new token on each call. |
| Card actions reject with `NotConnectedError` or `TimeoutError` | The client does not queue Card Actions offline. Check for the `connected` state, and let the user try again. |
