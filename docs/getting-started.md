# Integration walkthrough

This guide takes a fresh checkout to a working Kithwire setup. You start the backing services, test live clients, provision data with `@kithwire/server`, connect a client SDK, and sign in to the Admin Console.

**Prerequisites:** Install Node.js **24.9.0+** (`.nvmrc` pins the CI version), pnpm **9.15.4**, and Docker. For iOS, also install CocoaPods and Xcode with a simulator runtime. The client and server SDKs are published to npmjs.com (`@kithwire/*`), Maven Central (`io.github.kithwire:*`), and Swift Package Manager; this walkthrough runs the gateway and sample apps from a repository checkout.

## 1. Backing services and gateway

```bash
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs
docker compose up -d --wait postgres rustfs
pnpm db:migrate
pnpm rustfs:setup
pnpm --filter @kithwire/chat-core build
pnpm app:create demo Demo
pnpm example:services
```

Keep this terminal open. The gateway listens on **`:3100`**, and the session backend for the demo listens on **`:3001`**. In a second terminal, seed the demo data and build the workspace:

```bash
pnpm seed
pnpm build
```

`pnpm seed` creates or rotates the demo backend's API key and writes it to the gitignored `examples/backend-api-key.json`. The root Compose file is for development only; for production, use the dedicated Compose file, which ships no default secrets (see [Self-hosting](operations.md)).

<details>
<summary>How <code>dev-credentials.mjs</code> manages <code>.env</code> and checks secrets</summary>

- **First run:** The script writes a private `.env` file with new values for `SESSION_SIGNING_KEYS` and `CONSOLE_AUTH_SECRET`, and a commented `KITHWIRE_OWNER_EMAIL` line. The gateway's own decoders then check these values.
- **Later runs:** The script keeps every value that you set. It fills in only missing secrets and old placeholders. To check the values and write nothing, add `--check`.
- **Secret rule:** A gateway secret must have at least 32 bytes and at least 8 different characters. It must not contain a value that this repository publishes.
- **Console:** To disable the Console, set `CONSOLE_ENABLED=false`.
- **Repeated seeds:** `pnpm seed` uses the active demo channels again, with the same IDs and history. If a demo channel is archived, the script creates a new active channel.

</details>

## 2. Verify live clients

### Web

```bash
pnpm example:web
```

1. Open [Alice](http://localhost:3000/?user=alice) and [Bob](http://localhost:3000/?user=bob) in two browser tabs.
2. In each tab, select **Alice & Bob** and wait for the **connected** status.
3. In one tab, send a plain message, then `/link`, then `/action`.
4. In the other tab, select **Accept** on the action card.

The gateway records the decision, and both tabs change to the answered state.

> **Security note on `visible_to`:** The `/action-for` command sets `metadata.visible_to`, and only the target user's client then renders the card. This field is a **rendering hint, not an access boundary**. The gateway still delivers the message to every channel member through WebSocket, REST history, and the Console. Put confidential content in a channel whose members are all authorized to read it.

### React Native (iOS simulator)

With the gateway in operation, run these commands:

```bash
pnpm --filter @kithwire/example-react-native pods --deployment
pnpm example:rn
# In another terminal:
pnpm example:rn:ios
```

Select Alice or Bob in the simulator, then exchange messages with the opposite user in the web tab. A simulator can reach `localhost`, but a physical device cannot. For a device, set `KITHWIRE_GATEWAY_URL` to an address that it can reach. Then run `pnpm seed` again and reload the app.

## 3. Provision users, channels, and sessions from your backend

Your backend authenticates each user, then calls the Admin API with a scoped API key (`Authorization: Bearer kithwire_sk_…`). Through that API, it creates users and channels, and issues the session tokens that client SDKs connect with.

Give the key only the grants that your backend needs. Create it in the Console, or run `pnpm apikey:create <app> <name> --grants users.write,sessions.issue,channels.write,members.write`. For the grants, see [Admin Console](console.md#api-keys). For the routes, see [`packages/gateway/openapi.json`](../packages/gateway/openapi.json).

This example uses [`@kithwire/server`](server-sdk.md):

```ts
import { createKithwireServer } from "@kithwire/server";

const kithwire = createKithwireServer({
  baseUrl: "http://localhost:3100",
  apiKey: process.env.KITHWIRE_API_KEY!,
  applicationId: "demo",
});

await kithwire.users.upsert("alice", { nickname: "Alice" });
await kithwire.users.upsert("bob", { nickname: "Bob" });
const channel = await kithwire.channels.create({
  type: "direct",
  participants: [
    { userId: "alice", role: "member" },
    { userId: "bob", role: "member" },
  ],
});
// Per signed-in user, from a route of your backend: the token their client SDK connects with.
const { token } = await kithwire.users.sessions.issue("alice");
```

Three rules apply to every integration:

- **Channel discovery is policy-controlled.** By default, clients list their authorized channels and unread counts through `GET /chat/v1/channels` and `GET /chat/v1/channels/unread`. Store channel UUIDs in your own database and deny `channel.list` in Application policy if you want strictly server-driven channel IDs.
- **The SDK URL is an origin.** Pass the gateway origin (`http://localhost:3100`) as `url`, without `/channels` or `/ws`. Behind a path prefix, proxy the root paths `/channels/*`, `/session`, and `/ws` (with WebSocket upgrade), or give the gateway its own hostname.
- **The server manages policy by default.** Clients cannot change channels or membership unless the policy permits it. Display roles give no authority.

<details>
<summary>Get a demo session token with curl</summary>

```bash
curl --fail http://localhost:3001/session -H 'Content-Type: application/json' -d '{"user_id":"alice"}'
```

On client REST routes, send the returned `token` as `Authorization: Bearer <token>`.

</details>

## 4. Wire a client SDK

Add `@kithwire/chat-core` and the SDK for your platform as `workspace:*` dependencies. Then run `pnpm install`.

### React Web

```tsx
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react";
import "@kithwire/chat-react/styles.css";

// Your backend authenticates the person and returns a Kithwire session token.
// The client asks once per signed-in user and keeps the token; it asks again
// only when the gateway refuses it.
async function getSessionToken(): Promise<string> {
  const response = await fetch("/api/chat-session", { method: "POST" });
  if (!response.ok) throw new Error(`No chat session: ${response.status}`);
  return (await response.json()).token;
}

// The gateway's origin: no /chat/v1, no /ws.
const client = createKithwireClient({
  url: "http://localhost:3100",
  getToken: getSessionToken,
});

export function Conversation(props: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      <div style={{ height: 600 }}>
        <KithwireChannel channelId={props.channelId} />
      </div>
    </KithwireChatProvider>
  );
}
```

### React Native

```tsx
// getSessionToken is your backend's route; mmkv is `new MMKV()` from
// react-native-mmkv.

const client = createKithwireClient({
  url: "http://localhost:3100", // the gateway's origin
  getToken: getSessionToken,
  storage: new MMKVCacheAdapter(mmkv), // unsent messages survive restarts
});

export function ChatScreen(props: {
  userId: string;
  channelId: string;
  onBack: () => void;
}) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      <KithwireChannel channelId={props.channelId} onBack={props.onBack} />
    </KithwireChatProvider>
  );
}
```

### Native Swift and Kotlin

- **iOS (UIKit / SwiftUI):** Add the repository as a Swift Package and select `KithwireChatUI`. Then present `KithwireChannelViewController(client:channelId:)` or `KithwireChannelView`. See [iOS integration](ios-integration.md).
- **Android (Views / Compose):** Add `io.github.kithwire:chat-ui:0.3.1` (or `chat-ui-compose:0.3.1`) from Maven Central, then host `KithwireChannelFragment.Builder(channelId).build()` or `KithwireChannelScreen`. See [Android integration](android-integration.md).
- **Native samples:** Before you build a sample, run `pnpm seed`, then `node scripts/native/prepare-samples.mjs`.

> **Token and transport behavior:** The client calls `getToken` once for each signed-in user. It asks for a new token only if the gateway rejects the token or the user changes. WebSocket authentication uses the `Sec-WebSocket-Protocol` header, never a query string. Outside `localhost`, use HTTPS and WSS.
>
> If a client cannot connect, first check `GET /health` and `CORS_ORIGINS`. Then make sure that the token is not expired or revoked, and that the user is a member of the channel.

## 5. Styling, cards, and localization

Import the web stylesheet once, in your app entry or in the Next.js root layout. It does not depend on Tailwind:

```tsx
import "@kithwire/chat-react/styles.css";
```

- **Themes:** Override the `--color-kithwire-*` tokens with CSS or with the `theme` prop of `KithwireChatProvider`. SDK selectors have zero specificity, so your styles take priority without `!important`. See [Theming & tokens](design/standard-theme.md).
- **React Server Components:** `@kithwire/chat-react` is a client boundary. On the server, import the pure helpers (`getMessageType`, `calcMessageGrouping`, `getCardActions`, `isVisibleTo`) from `@kithwire/chat-react/utils`.
- **Custom cards:** The built-in cards do not reserve any custom type. Register only the cards that your product uses, or pass `builtinCardRenderers` to accept the full set:

```tsx
import { ActionCard, LinkPreviewCard } from "@kithwire/chat-react";
const cardRenderers = {
  action_card: ActionCard,
  link_preview: LinkPreviewCard,
};
// Pass cardRenderers to KithwireChatProvider (web or React Native).
```

Each renderer receives `onAction` and `actions`. Call `onAction` to send a Card Action, which the gateway records. Read `actions` for the earlier actions from the reserved `metadata._actions` field. For full examples, see [examples/web/app/cards/](../examples/web/app/cards/) and [examples/react-native/src/cards/](../examples/react-native/src/cards/).

<details>
<summary>Notes on localization, uploads, and modal focus</summary>

- **Localization:** Pass your `strings` overrides to `KithwireChatProvider`. For standalone web components, pass them to `LocalizationProvider`.
- **Attachment retries:** To load a failed attachment again, the SDK needs a connected provider and a stored message. An attachment with a valid URL opens directly.
- **Upload limit on React Native:** On the binary upload path, `useUpload` accepts files up to 10 MiB. It rejects a file whose size changes before the `PUT`. For larger files, use a native streaming uploader in your host app.
- **Web modal focus:** `Modal` accepts a `label`, holds the focus while it is open, and restores the focus when it closes. Inside a cross-origin PDF iframe, the browser owns the Escape key. The close button and the Tab key still work.

</details>

## 6. Admin Console

1. Set `KITHWIRE_OWNER_EMAIL` in `.env`.
2. Restart `pnpm example:services`.
3. Create a set-password link:

```bash
pnpm operator:reset-password you@example.com
```

The link works one time, and the terminal shows it only once. Its token is in the URL fragment. Open the link, set a password, and sign in at `http://localhost:3100/console`. To work on the Console itself, run `pnpm console:dev`, which serves it on `:3200`. For the full guide, see [Admin Console](console.md).
