# React Web Integration

`@kithwire/chat-react` adds real-time chat, file uploads, AI Agent Streams, and Action Cards to React and Next.js apps. This guide takes you from installation to a themed, localized conversation. For hooks, custom layouts, and the full component tables, see the [React API reference](react-web-reference.md).

> **Runnable example:** [`examples/web/`](../examples/web/) is a Next.js 15 App Router app that shows one conversation in two ways. The route `/connected/:channelId` uses `<KithwireChannel>`, and `/chat/:channelId` uses the hooks. Run `pnpm example:web` to start it. The command `pnpm typecheck` compiles every TypeScript block in this guide.

## Installation

Install `@kithwire/chat-react` from npm. It requires `react` and `react-dom` `>=18.0.0`, and ships ESM, CJS, TypeScript declarations, and `styles.css`.

```bash
npm install @kithwire/chat-react
# or: pnpm add @kithwire/chat-react
```

## Quick start

1. Create one `ChatClient` outside React.
2. Wrap your app in `KithwireChatProvider`.
3. Mount `<KithwireChannel>` in a container that has a height.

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

That is a complete chat screen. `<KithwireChannel>` supplies the header, message history, live messages, Agent Streams, typing indicators, and read receipts. It also handles file uploads, send retries, and the connection banner.

**Backend responsibilities**

Your server owns users, channels, and sessions. Use [`@kithwire/server`](server-sdk.md) or call the Admin API directly. Never expose an API key to a browser.

- **Users:** Upsert each user with `PUT /admin/v1/applications/:app/users/:userId`. Other members see the `nickname` that you store.
- **Channels:** Create channels and manage their members on your server. Clients list their authorized channels and unread counts with `<KithwireChannelList>`, `useChannels()`, and `useTotalUnreadCount()`, or your app can pass specific channel IDs directly (and deny `channel.list` in Application policy to disable client-side discovery).
- **Sessions:** Authenticate the user, then create a session token with `POST /admin/v1/applications/:app/users/:userId/session-tokens`. Your `getToken` function returns this token.

## Client and provider

### `createKithwireClient`

Create the client once, at module scope. This is safe during SSR, because the client opens no socket until a provider mounts or you call `client.connect(userId)`.

```tsx
const storage = new LocalStorageCacheAdapter();

const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: getSessionToken,
  // Unanswered sends survive a reload and are sent by the next page load.
  storage,
  // Only when one origin signs users in to several Applications.
  applicationId: "support",
  timeouts: { connectMs: 10_000, sendMs: 5_000, streamIdleMs: 60_000 },
});
```

| Option | Type | Description |
|--------|------|-------------|
| `url` | `string` | The gateway origin, such as `https://chat.example.com`. A path such as `/channels` or `/ws`, a query, a fragment, or credentials cause a `TypeError`. |
| `getToken` | `() => string \| Promise<string>` | Returns the session token of the user. The client calls it once per user, and again if the gateway rejects the token or the user changes. Throw `AuthError` if the user signed out. |
| `storage` | `CacheStorage` | Holds unanswered sends. The default, `MemoryCacheAdapter`, loses them on a page reload. Pass `new LocalStorageCacheAdapter()` to keep them. |
| `applicationId` | `string` | Keeps stored sends apart when one origin signs users in to more than one Application. |
| `timeouts` | `{ connectMs?, sendMs?, streamIdleMs? }` | Time limits in milliseconds. The defaults are `10_000`, `5_000`, and `60_000`. |
| `cache` | `{ staleThresholdMs?, ... }` | `staleThresholdMs` is the maximum age of an unanswered send. After this time (default 24 h), the send fails. |
| `deps` | `Partial<ClientDeps>` | Replaces the clock, timers, IDs, `fetch`, or `reportError`. The client reports uncaught subscriber and storage errors to `reportError`. |

<details>
<summary>Reconnects, storage resilience, and custom transports</summary>

- **Reconnects:** The client reconnects with exponential backoff and full jitter. The maximum wait doubles from 1 s to 30 s. The token travels in `Sec-WebSocket-Protocol` as `kithwire-token.<jwt>`, never in a query string.
- **`LocalStorageCacheAdapter`:** The adapter reads `window.localStorage` on each call. If storage fails because of a quota, private mode, or SSR, the adapter acts as an empty cache and calls `onError`.
- **Custom transport:** To supply your own `Transport` or `WebSocketTransport`, import `createKithwireClient` from `@kithwire/chat-core`.

```ts
const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: getSessionToken,
  // Any Transport: the shared WebSocketTransport, or your own.
  transport: new WebSocketTransport(),
  storage: new MemoryCacheAdapter(),
  // What has no caller to reject (a storage call that threw) lands here.
  deps: { reportError: (error) => console.error("Kithwire", error) },
});
```

</details>

### `KithwireChatProvider`

The provider connects the client for `userId` when it mounts and disconnects when it unmounts. Child components read the theme, strings, card renderers, and user names from it.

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
| `client` | `ChatClient` | Required. The client from `createKithwireClient`. |
| `userId` | `string` | Required. When this value changes, the provider disconnects and resets all cached state in the same render. |
| `resolveUserName` | `(userId: string) => string \| null \| undefined` | Returns the display name for a user ID. Keep the function reference stable. |
| `cardRenderers` | `Record<string, CardRenderer>` | Renderers for custom cards and for Agent reasoning and activity. |
| `strings` | `Partial<ChatStringSet>` | Replaces UI text and accessibility labels. |
| `appearance` | `"light" \| "dark" \| "system"` | Selects the [Standard theme](design/standard-theme.md) palette. `"system"` follows `prefers-color-scheme`. Without this prop, the UI uses the CSS tokens on `:root`. |
| `theme` | `WebTheme` | Inline values for `--color-kithwire-*`. They override `appearance` and CSS rules. |
| `timeouts`, `cache` | Client options | Memoize these objects. A new object reference causes a reconnect. |

## `<KithwireChannel>`

`<KithwireChannel>` is a complete, connected conversation view. It fills its container with `height: 100%`, so give that container a height.

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `channelId` | `string` | — | Required. The channel UUID. |
| `onBack` | `() => void` | — | Shows a back button in the header and handles its click. |
| `renderHeader` | `({ channel }) => ReactNode` | `ChatHeader` | Replaces the header. Return `null` to hide it. |
| `renderComposer` | `(props: KithwireChannelComposerProps) => ReactNode` | `MessageInput` | Replaces the composer. Your component receives `send`, `sendFile`, `uploading`, `startTyping`, `stopTyping`, and `disabled`. |
| `readOnly` | `boolean` | `false` | Hides the composer. |
| `cardRenderers` | `Record<string, CardRenderer>` | — | Adds or replaces card renderers for this channel only. |
| `onBeforeSendMessage` | `(params) => params \| Promise<params>` | — | Changes a text message before the send, for example to add `metadata`. If the user or channel changes before this callback resolves, the SDK does not send the message. |
| `onMessageSent` / `onSendFailed` | callbacks | — | Reports the result of each text send. File upload errors appear inline instead. |
| `attachments` | `boolean` | `true` | Shows the attach button and permits file uploads. |
| `markAsRead` | `boolean` | `true` | Marks the newest visible incoming message as read while the tab is visible. |
| `className` | `string` | — | CSS class for the root element. |

**Built-in states**

- **Load:** A placeholder appears until the channel loads.
- **Load error:** The view shows `CHANNEL_UNAVAILABLE` or `MESSAGES_UNAVAILABLE` with a retry button. After a network error, it also tries again on reconnect.
- **Lost connection:** A banner appears, but the composer stays enabled and queues each send. Only the `unauthorized` state disables the composer.
- **Failed send:** The message row shows a retry button. A retry keeps the same `clientMsgId`.

This example replaces the header and composer, adds metadata to each message, and logs failed sends:

```tsx
function Composer({
  send,
  startTyping,
  stopTyping,
  disabled,
}: KithwireChannelComposerProps) {
  const [draft, setDraft] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim() === "") return;
        send({ content: draft });
        stopTyping();
        setDraft("");
      }}
    >
      <input
        value={draft}
        disabled={disabled}
        onChange={(event) => {
          setDraft(event.target.value);
          if (event.target.value === "") stopTyping();
          else startTyping();
        }}
      />
      <button type="submit" disabled={disabled}>
        Send
      </button>
    </form>
  );
}

export function SupportChannel({ channelId }: { channelId: string }) {
  return (
    <KithwireChannel
      channelId={channelId}
      renderHeader={({ channel }) => (
        <h2>{String(channel.metadata.subject ?? "Support")}</h2>
      )}
      renderComposer={(composer) => <Composer {...composer} />}
      onBeforeSendMessage={(params) => ({
        ...params,
        metadata: { ...params.metadata, source: "web" },
      })}
      onSendFailed={(error) => console.warn("Not sent", error)}
    />
  );
}
```

To control the message rows or the full layout, see [Compose it yourself](react-web-reference.md#compose-it-yourself).

## Display names

The UI never shows a raw user ID. The SDK checks these sources in order and uses the first match:

1. The result of `resolveUserName(userId)` on `KithwireChatProvider`. Keep this function reference stable.
2. The `nickname` from the channel participants or from a WebSocket sender profile.
3. The string `strings.UNKNOWN_USER`, which is `"Someone"` by default.

If another user has the name `"You"`, the UI shows `strings.NAMED_LIKE_YOU(name)` to prevent confusion.

Custom components can read the same names with `useUserNames()`:

```tsx
function SenderName({ userId }: { userId: string }) {
  const nameOf = useUserNames();
  // undefined when nobody knows a name: show your own stand-in, not the id.
  return <span>{nameOf(userId) ?? "Someone"}</span>;
}
```

## Custom cards

A custom card is a message with `type: "custom"` and a `customType` that your app defines. Always include plain-text `content`, because clients without a renderer for that type show it instead.

The SDK also supplies `LinkPreviewCard` and `ActionCard`. Spread `builtinCardRenderers` to enable them. `ActionCard` handles the types `action_card`, `action`, and `agent.input`.

```tsx
const RefundRequestCard: CardRenderer = ({
  metadata,
  content,
  actions,
  currentUserId,
  senderIsAgent,
  onAction,
}) => {
  const [error, setError] = useState<string | null>(null);
  const nameOf = useUserNames();
  const latest = actions[actions.length - 1];
  return (
    <article>
      <strong>
        {typeof metadata.title === "string" ? metadata.title : content}
      </strong>
      {senderIsAgent && <small> · suggested by an agent</small>}
      <p>{typeof metadata.body === "string" ? metadata.body : ""}</p>
      <button
        type="button"
        disabled={latest !== undefined}
        onClick={() =>
          onAction("approve").catch((e: Error) => setError(e.message))
        }
      >
        Approve
      </button>
      {latest && (
        <small>
          {latest.userId === currentUserId
            ? "You"
            : (nameOf(latest.userId) ?? "Someone")}{" "}
          answered: {latest.action}
        </small>
      )}
      {error && <small role="alert">{error}</small>}
    </article>
  );
};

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

function RefundRequestButton({ channelId }: { channelId: string }) {
  const { sendMessage } = useMessages(channelId);
  return (
    <button
      type="button"
      onClick={() =>
        sendMessage({
          type: "custom",
          customType: "refund_request",
          content: "New refund request", // shown where no renderer is registered
          metadata: {
            title: "Refund request",
            body: "Order 1042: confirm the $24.00 refund.",
          },
        })
      }
    >
      Send refund request
    </button>
  );
}
```

| `CardRenderProps` | Type | Notes |
|---|---|---|
| `message`, `messageId` | `Message`, `number` | `messageId` is `0` until the gateway confirms the message. |
| `customType`, `metadata`, `content` | `string`, `Record<string, unknown>`, `string` | Validate `metadata` before you read it. |
| `actions` | `CardActionRecord[]` | The recorded answers `{ userId, action, data, at }` from `metadata._actions`. This array is read-only. |
| `currentUserId`, `senderIsAgent` | `string \| undefined`, `boolean` | `senderIsAgent` comes only from `Participant.isAgent`, never from message metadata. |
| `onAction` | `(action, data?) => Promise<void>` | Sends a Card Action to the gateway. The client does not queue Card Actions offline. The promise rejects with `CardActionError` (`not_sent`), `NotConnectedError`, `TimeoutError`, or `ProtocolError`. |

> **`metadata.visible_to` is a display hint, not access control.** Clients hide a message if `metadata.visible_to` does not contain `currentUserId`. The gateway still sends that message to every channel member. In custom lists, apply the same filter with `isVisibleTo(message, currentUserId)`.

## Agent Streams

An AI Agent is a participant with `metadata.agent === true`, which the SDK exposes as `Participant.isAgent`. During a turn, the Agent sends temporary `stream.updated` snapshots of its `text`, `reasoning`, and `activity`. The UI shows them as one live placeholder.

To complete the turn, the Agent sends one durable Message with a `clientMsgId` equal to the `streamId`. That Message replaces the placeholder in the same position. See [AI Agents & Streams](eve-integration.md).

### Driving a Stream

To watch the full lifecycle, run `pnpm example:stream-demo` against the local gateway. An Agent client can also send the stream frames directly:

```ts
const streamId = crypto.randomUUID(); // must be a UUID: the gateway refuses anything else
agent.streamMessage(
  channelId,
  streamId,
  "reasoning",
  "Looking up the order…",
);
agent.streamMessage(
  channelId,
  streamId,
  "activity",
  JSON.stringify([{ id: "a", label: "Search orders", status: "running" }]),
);
agent.streamMessage(channelId, streamId, "text", "Your order shipped today.");
await agent.sendMessage(channelId, {
  content: "Your order shipped today.",
  clientMsgId: streamId, // the same id: the placeholder is confirmed in place
  metadata: {
    activity: [{ id: "a", label: "Search orders", status: "done" }],
  },
}).promise;

// A turn that ends without a Message: the placeholder disappears.
const cancelledId = crypto.randomUUID();
agent.streamMessage(channelId, cancelledId, "text", "Never mind");
agent.endStream(channelId, cancelledId, "cancelled");
```

### Customizing agent reasoning and activity

When the sender is an Agent, `MessageContent` shows two panels above the text body. `ReasoningPanel` uses the reserved key `agent.reasoning`, and `ActivityList` uses `agent.activity`. To replace either panel, set its key in `cardRenderers`:

```tsx
const Reasoning: AgentRenderer = ({ metadata, streaming }) =>
  metadata.reasoning ? (
    <aside style={{ opacity: streaming ? 0.7 : 1 }}>{metadata.reasoning}</aside>
  ) : null;

const Activity: AgentRenderer = ({ metadata }) => (
  <ol>
    {metadata.activity?.map((item) => (
      <li key={item.id}>
        {item.status}: {item.label}
      </li>
    ))}
  </ol>
);

const withAgentRenderers = {
  refund_request: RefundRequestCard, // an ordinary custom card
  [AGENT_REASONING_KEY]: Reasoning, // "agent.reasoning"
  [AGENT_ACTIVITY_KEY]: Activity, // "agent.activity"
};
```

<details>
<summary>Stream placeholder invariants &amp; Agent badge</summary>

- **Snapshots replace, they do not append.** Each snapshot replaces the previous one of its kind (`text`, `reasoning`, or `activity`). The SDK ignores invalid `activity` JSON.
- **A placeholder belongs to its sender.** No other member can overwrite or cancel the stream of an Agent.
- **Placeholders do not persist.** The SDK removes them on disconnect, on `stream.ended`, or when `timeouts.streamIdleMs` expires.
- **The header identifies Agents.** `ChatHeader` shows `<AgentBadge />` if any participant has `isAgent: true`.

</details>

## Theming and localization

### Theming

Import `@kithwire/chat-react/styles.css` once. The stylesheet does not depend on Tailwind. Its rules use `:where(...)`, so they have zero specificity and your own CSS overrides them.

To change colors, set `--color-kithwire-*` tokens in the provider `theme` prop or on `:root`. [Theming & tokens](design/standard-theme.md) lists all 17 color tokens and their contrast rules.

```tsx
const theme: WebTheme = {
  "--color-kithwire-primary": "#FF3B30",
  "--color-kithwire-bubble-outgoing": "#FF3B30",
  "--color-kithwire-bg": "#FAFAFA",
};

function ThemedChat(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId} theme={theme}>
      {props.children}
    </KithwireChatProvider>
  );
}
```

### Localization

Pass the strings that you want to replace to `strings` on `KithwireChatProvider`. For components outside a provider, use `LocalizationProvider`.

Some keys, such as `TYPING_INDICATOR`, `NEW_MESSAGES`, and `ANSWERED`, are functions, so each locale controls its own word order. [`localization/types.ts`](../packages/react/src/localization/types.ts) defines every key of `ChatStringSet`.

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

## File uploads

`<KithwireChannel>` includes file uploads. For a custom composer, `useUpload(channelId)` does the full sequence: presign, PUT, then file message. If the component unmounts or the user changes, the hook stops and posts no message.

```tsx
function AttachButton({ channelId }: { channelId: string }) {
  const { uploadAndSend, uploading, error } = useUpload(channelId);
  return (
    <label>
      {uploading ? "Uploading…" : "Attach"}
      <input
        type="file"
        hidden
        disabled={uploading}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Resolves the stored Message, or null when the upload failed.
          if (file) void uploadAndSend(file);
        }}
      />
      {error && <span role="alert">{error}</span>}
    </label>
  );
}
```

The gateway accepts these file types and sizes:

| Category | Max size | Allowed extensions |
|----------|----------|--------------------|
| Images | 25 MiB | `jpg`, `jpeg`, `png`, `gif`, `webp`, `heic` |
| Documents | 25 MiB | `pdf`, `doc`, `docx`, `xls`, `xlsx` |
| Videos | 100 MiB | `mp4`, `mov` |

<details>
<summary>Manual three-step upload and gateway reservation rules</summary>

```tsx
async function sendFile(client: ChatClient, channelId: string, file: File) {
  const attachment = {
    fileName: file.name,
    mimeType: file.type || "application/octet-stream",
    fileSize: file.size,
  };
  // 1. A presigned PUT bound to the declared size.
  const { uploadUrl, storageKey } = await client.requestUpload(
    channelId,
    attachment,
  );
  // 2. The bytes go straight to storage.
  const put = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": attachment.mimeType },
    body: file,
  });
  if (!put.ok) throw new Error(`Storage refused the upload: ${put.status}`);
  // 3. The file message, over REST.
  return client.sendFileMessage(channelId, {
    content: file.name,
    attachments: [{ storageKey, ...attachment }],
  });
}
```

- **Reservation:** Each presign reserves `{user, channel, fileSize}` for 1 hour. A user can hold at most 20 pending uploads or 256 MiB, and can request 30 presigns per minute.
- **Commit:** The gateway checks the size of the uploaded file, then copies the object to an immutable attachment key. The file extension sets the stored MIME type. See [Wire protocol — Uploads](protocol.md#uploads).

</details>

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `"Kithwire gateway URL … has the path …"` | The `url` option accepts only the gateway origin, such as `https://chat.example.com`. Remove `/channels` or `/ws`. |
| `"useKithwireChatContext must be used within KithwireChatProvider"` | The component is outside the provider. Mount it inside `KithwireChatProvider`. |
| Sender shows `"Someone"` | The SDK found no name. Pass `resolveUserName`, or set a `nickname` for each user on the server. |
| Session repeatedly enters `unauthorized` | Two 4001 or 401 rejections in a row end the session. Make sure that `getToken` returns a new, unexpired token on each call. |
| Theme overrides do not apply | The stylesheet is missing, or an inline `theme` prop overrides your CSS. Import `@kithwire/chat-react/styles.css` once and check the prop. |
| Card action rejects with `NotConnectedError` or `TimeoutError` | The client does not queue Card Actions offline. Check for the `connected` state, and let the user try again. |
| Duplicate messages on send | Your code adds sent messages to the list. Remove that code, because `useMessages` already shows each send immediately. |

<details>
<summary>Gateway limits and recovery notes</summary>

**Default gateway limits**

| Limit | Default |
|---|---|
| Sockets | 5 per user |
| Frame size | 64 KiB |
| Message content | 5,000 characters |
| Message metadata | 10 KB |
| Message rate | 30 per minute per user and 60 per minute per channel (`4029`) |
| Stream rate | 10 frames per second per user |
| Channel size | 100 active members (`ChannelFullError`) |

**Missed-event recovery:** If the gateway cannot guarantee that a client received every event, it closes the socket with code `1011` and names the channel. The SDK then reconnects and reconciles the latest 100 messages.

</details>
