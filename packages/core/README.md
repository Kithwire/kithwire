# @kithwire/chat-core

This package holds the Kithwire protocol contract, the client, and the shared logic behind `@kithwire/chat-react` and `@kithwire/chat-react-native`. It depends on no UI framework.

```bash
npm install @kithwire/chat-core
```

## Contents

- **Types**: `Channel`, `Message`, `Participant`, `UserInfo`, `Attachment`, `StreamUpdate`, and `CardActionEvent`, with the lists `MESSAGE_TYPES` and `SENDABLE_MESSAGE_TYPES`.

- **Protocol**: The WebSocket frame types match the wire format: `ClientFrame`, `ServerFrame`, and `MessageWire`.

  `decodeServerFrame` checks each server frame against its shape in `server-frame-shapes.ts`. It never throws. For an invalid frame, it returns a `FrameDecodeError` with the reason `not_json`, `unknown_type`, or `malformed`. Native decoders use the same rules as JSON Schemas in `serverFrameSchemas`.

  The module also defines these constants and helpers:
  - Error codes, `CLIENT_ACTIONS`, `WIRE_ID_PATTERN`, `isWellFormedText`, and `WS_PROTOCOL`.
  - The close reasons that tell a client to sync again.
  - The gateway limits: `MESSAGE_CONTENT_MAX`, `METADATA_MAX_BYTES`, the Stream limits, `SYNC_BATCH_MAX`, `MESSAGE_PAGE_MAX`, and `DEFAULT_STREAM_IDLE_MS`.

- **Client**: `createKithwireClient({ url, getToken, transport, storage?, applicationId?, timeouts?, cache?, deps? })` constructs a `ChatClientImpl`, which implements the `ChatClient` interface. Use `deps` to replace the timers, clock, ids, `fetch`, or socket factory. `@kithwire/chat-react` and `@kithwire/chat-react-native` export the same function with the transport already set.

  The `url` must be the origin of the gateway. `gatewayRoot(url)` refuses a path (such as `/chat/v1` or `/ws`), a query, a WebSocket scheme, or credentials. The `TypeError` that it throws names the mistake.

  The client keeps the session token that `getToken` returns for the user. It calls `getToken` again only when the gateway refuses that token or when another user connects.

  `connect()` rejects with `RequestSupersededError` when another `connect()` or a `disconnect()` overtakes it. `disconnect()` rejects the pending sends and drops the sends that this client queued. For uploads, use `requestUpload` and `sendFileMessage`.

  Every failure has a typed error, which the package root exports:
  - Session and protocol: `AuthError`, `ProtocolError`, and `FrameDecodeError`.
  - REST: `HttpResponseError` (with the REST `status`), `InvalidPayloadError`, and `ChannelFullError`.
  - Connection: `ConnectionClosedError`, `NotConnectedError`, and `TimeoutError`.
  - Requests and sends: `RequestSupersededError`, `RequestCancelledError`, `SendExpiredError`, and `CardActionError`.

  `onProtocolError` reports each frame that the client refuses and each error frame that answers no pending send.

- **Identity**: An identity is one user of one Application on one gateway. `client.userId` is the user that `connect` last named. It is `undefined` before the first `connect` and while the session is refused.

  `identityEpoch` counts the identities that the client ended. `onIdentityReset` reports each change with a reason:
  - `"switched"`: `connect` named another identity. This is another user, or the same user after `configure({ applicationId })` selected another Application.
  - `"unauthorized"`: The gateway refused the session permanently.
  - `"signed_in"`: Your code called `connect` after such a refusal.

  Between `"unauthorized"` and `"signed_in"`, every REST request rejects with `AuthError` and never reaches the gateway. Thus, load data again only on `"switched"` and `"signed_in"`.

  A REST request belongs to the identity that made it. When that identity ends, the client does not send the request or use its response. The request rejects with `RequestSupersededError`, even if its network call fails later.

  A reconnect or a `disconnect()` keeps the identity and its requests, with one exception: `getMessages`. An active `getMessages` call rejects with `RequestSupersededError` in these conditions:
  - The socket leaves `connected` after its first connection.
  - Your code calls `connect()` or `disconnect()`.

  This rule prevents a page from an old connection from moving the sync cursors of a new one. `createChannelMessages` loads the page again automatically. Other callers must repeat the call.

  When the identity ends, `createChannelMessages`, `createChannelStreams`, `trackChannel`, and `createAttachmentUrls` drop their data, even without subscribers. They load again for the next identity.

- **Transport**: The `Transport` interface and the shared `WebSocketTransport`. The transport uses full-jitter backoff and changes state only through the connection table.

- **State Machines**: `nextMessageState()` moves a message from pending to sent or failed. `nextConnectionState()` applies the `CONNECTION_EVENTS`: `connect`, `open`, `drop`, `refresh`, `authRejected`, and `disconnect`.

- **Collections**: `messageReducer` keeps messages in order, removes duplicates by two keys, and checks the sender before it confirms a pending message. These controllers serve one channel screen:
  - `createChannelMessages` holds the message list of one channel: `status`, `error`, `hasMore`, `loadingMore`, `send`, `resend`, `loadMore`, and `reload`.
  - `createChannelStreams` holds the live Streams of one channel.
  - `trackChannel` keeps one channel up to date. It has `reload()` and loads again after a lost connection.
  - `trackReadReceipts` holds the read receipts of one channel.
  - `createChannelSender` passes the sends of a channel screen through your callbacks. It drops a send if the identity or the screen changes first.

- **UI logic**: The shared rules for cards, read marks, attachments, and the timeline.
  - Cards: `CardRegistry`, `buildCardRenderProps`, `parseActionOptions`, and `isVisibleTo`. A registry can use a second registry for the types that it does not hold. `buildCardRenderProps` takes `senderIsAgent` from the channel participants, never from message metadata.
  - Read marks: `readByOthersUpTo(receipts, currentUserId)`, `newestReadableId(messages, currentUserId)`, and `createReadMarker`. The marker reports what is on the screen while the user looks at it.
  - Attachments and links: `createAttachmentUrls`, `attachmentKind`, `fileTypeLabel`, and `parseWebUrl`. The host that `parseWebUrl` shows is the host that opens.
  - Timeline: `buildTimeline`, `calcMessageGrouping()`, `isSameLocalDay()`, and `getMessageType()`. An unknown type resolves to `"unknown"`.
  - Names: `otherUserName` changes the name of another participant when it matches the signed-in user's own label.

- **Display names**: `createUserNames(client)` learns nicknames from the sender profiles in delivered messages (`carriedSenderName`). It ignores a nickname that is equal to the user id, and it forgets all names when the identity ends.

  `userDisplayName(userId, learned, resolve?, carried?)` looks for a name in this order:
  1. The resolver of the host app.
  2. The newest profile that the client learned. A cleared nickname stays cleared.
  3. `carried`, the name on the item itself, if the client learned no profile. An example is `carriedSenderName(message)`.

  If no source has a name, the result is `undefined`. It is never the user id.

- **PubSub**: A typed publish and subscribe factory. An error in one subscriber goes to `reportError` and does not affect the others.

- **OfflineQueue**: The ordered list of message sends that the gateway has not answered, online or offline. A send leaves the queue when the gateway acknowledges it or refuses it permanently, or when the client reports its failure to the caller.

  If the process stops before an acknowledgment, the next run sends the message again. The gateway recognizes the repeat and returns the stored message. The deduplication key is the channel plus the `client_msg_id`.

  Each send is one `CacheStorage` entry under `kithwire_queue_<scope>:<["channel_id","client_msg_id"]>`. `storageScope` builds the scope from the gateway URL, the user, and the Application (`ChatClientOptions.applicationId`), if known. The queue writes entries from the `connect()` call onward, before the token arrives.

  Clients share storage under these rules:
  - A client never reads, sends, or removes the entries of another identity, but it can delete expired ones.
  - Clients of one identity, such as two browser tabs or an earlier run, send what the others left unanswered.
  - When its session ends (`disconnect()`, another identity, or a refusal), a client removes only its own sends.

  The client replays unanswered sends before it reports `onConnectionStateChange("connected")`. It reports and drops entries that it cannot read.

- **Storage**: `CacheStorage`, `MemoryCacheAdapter`, `storageScope`, and `clearStoredSends(storage, identity)`. Kithwire has no logout call, so a closed session can leave unanswered sends from other clients of the same identity. To remove all unsent messages of a user, call `clearStoredSends` after `disconnect()`.

  A storage failure never fails a send or `connect()`. The client reports the error through `ClientDeps.reportError` and continues from memory:
  - If it cannot store a send, it still sends the message and replays it until the gateway answers.
  - If it cannot remove an answered send, it settles the send and tries the removal again on each reconnect.

## Testing entry points

- `@kithwire/chat-core/testing` supplies test doubles and helpers:
  - `FakeChatClient` implements all of `ChatClient`. It records what the SDK sends and plays server events through `emit`.
  - `StubTransport` is an in-memory `Transport` for tests that run the real `ChatClientImpl`.
  - `holdPages`, `holdSends`, and `createHeldClient` hold responses until the test releases them.
  - `makeMessage` and `flush` support fixtures and pending work.
  - `fuzzParameters(defaultRuns)` and `fuzzTimeout()` read `FUZZ_RUNS` and `FUZZ_SEED`.
- `@kithwire/chat-core/testing/arbitraries` supplies `fast-check` generators for channel message lists. It needs the optional peer dependency `fast-check` 4.10.2.

## Usage

```ts
const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway root, with no path suffix
  getToken: getSessionToken, // a Kithwire session token from your backend
  transport: new WebSocketTransport(),
});
await client.connect(userId);

// One channel's list: history, live messages, pending sends, Streams.
const channel = createChannelMessages(client, channelId, systemClock);
const stop = channel.subscribe(() => {
  const { messages, status } = channel.getSnapshot();
  console.log(status, messages.length);
});

const stored = await channel.send({ content: "Hello" }).promise;
console.log(stored.id);
stop();
```

The React and React Native SDKs wrap this API in `KithwireChatProvider`, `<KithwireChannel>`, and hooks.

## Build

```bash
pnpm build    # ESM + CJS + DTS
pnpm test     # Vitest, including property and model tests (FUZZ_RUNS / FUZZ_SEED for long runs)
pnpm typecheck
```

The files in `conformance/` (`fixtures.json` and `fuzz-corpus.json`) are generated. To write them again, run `pnpm conformance:generate` from the repository root.
