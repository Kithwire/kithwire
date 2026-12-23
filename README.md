<p align="center">
  <a href="https://kithwire.github.io/kithwire/">
    <img src="docs/site/favicon.svg" alt="Kithwire" width="64" height="64">
  </a>
</p>

<h1 align="center">Kithwire</h1>

<p align="center">
  <strong>Real-time messaging infrastructure you own.</strong><br>
  A single WebSocket and REST gateway backed by Postgres and S3. Drop a complete chat UI into Web, React Native, iOS, and Android apps, stream live AI agent output, and manage every application from an audited Admin Console.
</p>

<p align="center">
  <a href="https://kithwire.github.io/kithwire/"><strong>Documentation</strong></a> ·
  <a href="https://kithwire.github.io/kithwire/quickstart.html">Quickstart</a> ·
  <a href="https://kithwire.github.io/kithwire/api.html">HTTP API</a> ·
  <a href="https://kithwire.github.io/kithwire/operations.html">Self-Hosting</a> ·
  <a href="LICENSE">Apache 2.0</a>
</p>

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/site/assets/web-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/site/assets/web-light.png">
    <img alt="Kithwire channel in React Web: S3 file attachments, reasoning and tool steps from an AI agent, Action Cards, and read receipts" src="docs/site/assets/web-light.png" width="100%">
  </picture>
</p>

---

## Why Kithwire

- **Single-node Postgres gateway, no Redis:** One Node.js process serves WebSocket (`/ws`), Client REST, the Admin API, and the Admin Console. Postgres handles persistence and real-time delivery, and clients upload files directly to S3-compatible storage—so you have no separate message broker to operate.
- **Four native and web SDKs:** Drop-in channel views, live channel lists with unread counts, and headless primitives for **React**, **React Native**, **Swift (UIKit and SwiftUI)**, and **Kotlin (Views and Jetpack Compose)**. All four pass the same protocol fixtures and share the Standard theme.
- **First-class AI agents:** Agents join channels as standard participants and stream live text, reasoning, and tool steps while they work. When an agent needs a decision, it sends an interactive **Action Card** and the gateway records the answer.
- **Backend-owned access control:** Your backend authenticates users, manages channel membership, and issues short-lived session tokens with a scoped `kithwire_sk_` key. Clients never hold an API key and see only channels their active session is authorized to read (and applications can deny `channel.list` in policy to keep channel discovery strictly server-side).
- **Built-in Admin Console and audit log:** Open `/console` to manage applications, scoped API keys, HMAC-SHA256 webhooks, and per-application RBAC operators. Every operator conversation read is written to the audit log before content is returned.

<details>
<summary><strong>Preview native mobile SDKs &amp; Admin Console</strong></summary>
<br>
<table>
  <tr>
    <td align="center" width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/site/assets/ios-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/site/assets/ios-light.png">
        <img alt="Kithwire iOS Swift SDK" src="docs/site/assets/ios-light.png" width="220">
      </picture><br>
      <sub><strong>iOS (Swift)</strong> · UIKit &amp; SwiftUI</sub>
    </td>
    <td align="center" width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/site/assets/android-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/site/assets/android-light.png">
        <img alt="Kithwire Android Kotlin SDK" src="docs/site/assets/android-light.png" width="220">
      </picture><br>
      <sub><strong>Android (Kotlin)</strong> · Views &amp; Compose</sub>
    </td>
    <td align="center" width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/site/assets/rn-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="docs/site/assets/rn-light.png">
        <img alt="Kithwire React Native SDK" src="docs/site/assets/rn-light.png" width="220">
      </picture><br>
      <sub><strong>React Native</strong> · TypeScript UIKit</sub>
    </td>
  </tr>
</table>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/site/assets/console-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/site/assets/console-light.png">
    <img alt="Kithwire Admin Console" src="docs/site/assets/console-light.png" width="100%">
  </picture><br>
  <sub><strong>Admin Console</strong> · Applications, API keys, webhooks, RBAC operators, and audit log</sub>
</p>
</details>

---

## Quickstart

You need **Node.js 24.9+**, **pnpm 9.15.4**, and **Docker**.

### 1. Start the gateway and local storage

```bash
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs              # generates private local signing keys in .env
docker compose up -d --wait postgres rustfs   # loopback-only Postgres 16 + RustFS
pnpm db:migrate
pnpm rustfs:setup                             # initializes the upload bucket
pnpm --filter @kithwire/chat-core build
pnpm app:create demo Demo
pnpm example:services                         # gateway :3100 + demo session backend :3001
```

> Keep `postgres rustfs` in the command so Compose does not treat the one-time `rustfs-init` container's exit as an error.

### 2. Seed sample data and open the chat UI

Run these commands in a second terminal:

```bash
pnpm seed
pnpm build
pnpm example:web
```

Open **<http://localhost:3000/?user=alice>** and **<http://localhost:3000/?user=bob>** in two browser tabs. Select **Alice & Bob** in each tab, then send a message. To watch an AI agent stream reasoning, tool steps, and an Action Card into the channel, run `pnpm example:stream-demo`.

To open the **Admin Console**:

1. Set `KITHWIRE_OWNER_EMAIL` in `.env`.
2. Restart `pnpm example:services`.
3. Run `pnpm operator:reset-password <email>` to get a one-time setup link.
4. Open the link, set a password, and sign in at **<http://localhost:3100/console>**.

See [docs/console.md](docs/console.md) for operator management and [`examples/README.md`](examples/README.md) for the React Native, iOS, and Android sample apps.

---

## Integrate into Your App

### Backend (Admin API / `@kithwire/server`)

Your backend holds a scoped API key to create users and channels and issue short-lived session tokens:

```bash
pnpm apikey:create demo backend --grants users.write,sessions.issue,channels.write,members.write
export KITHWIRE_API_KEY=kithwire_sk_...
API=http://localhost:3100/admin/v1/applications/demo

curl -X PUT "$API/users/carol" -H "Authorization: Bearer $KITHWIRE_API_KEY" \
  -H 'Content-Type: application/json' -d '{"nickname":"Carol"}'
curl -X POST "$API/channels" -H "Authorization: Bearer $KITHWIRE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"type":"support","participants":[{"user_id":"carol","role":"member"}]}'
curl -X POST "$API/users/carol/session-tokens" -H "Authorization: Bearer $KITHWIRE_API_KEY" \
  -H 'Content-Type: application/json' -d '{}'
```

For Node.js backends, install `@kithwire/server` (`npm install @kithwire/server`) for a typed Admin API client and [signed webhook verification](docs/webhooks.md). The full OpenAPI spec is in [`packages/gateway/openapi.json`](packages/gateway/openapi.json).

### React (Web)

```bash
npm install @kithwire/chat-react
```

```tsx
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react";
import "@kithwire/chat-react/styles.css";

declare function getSessionToken(): Promise<string>; // your backend's route

const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway's origin
  getToken: getSessionToken,
});

export function App(props: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      <div style={{ height: 600 }}>
        <KithwireChannel channelId={props.channelId} />
      </div>
    </KithwireChatProvider>
  );
}
```

The component stylesheet uses zero-specificity selectors so your own CSS overrides it. Customize colors with `--color-kithwire-*` tokens or the provider's `theme` prop. See the [React guide](docs/react-web-integration.md) and [API reference](docs/react-web-reference.md).

### React Native

```bash
npm install @kithwire/chat-react-native
```

```tsx
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react-native";

declare function getSessionToken(): Promise<string>; // your backend's route

const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway's origin
  getToken: getSessionToken,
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

See the [React Native guide](docs/react-native-integration.md), [API reference](docs/react-native-reference.md), and [sample README](examples/react-native/README.md).

### iOS (Swift) & Android (Kotlin)

- **iOS 15+:** Add `https://github.com/Kithwire/kithwire.git` (`0.3.1`) via Swift Package Manager. Link `KithwireChatUI` for `KithwireChannelViewController` (UIKit) and `KithwireChannelView` (SwiftUI), or `KithwireChat` for the headless client. See the [iOS guide](docs/ios-integration.md).
- **Android API 24+:** Add `io.github.kithwire:chat-ui:0.3.1` (Views), `io.github.kithwire:chat-ui-compose:0.3.1` (Jetpack Compose), or `io.github.kithwire:chat-core:0.3.1` from Maven Central. See the [Android guide](docs/android-integration.md).

---

## Packages & Documentation

Browse and search all guides at **<https://kithwire.github.io/kithwire/>** (or run `pnpm docs:build` locally).

- **Guides:** [Quickstart](docs/site/quickstart.md) · [Integration walkthrough](docs/getting-started.md) · [AI Agents & Streams](docs/eve-integration.md) · [Theming & tokens](docs/design/standard-theme.md)
- **Client SDKs:** [React](docs/react-web-integration.md) · [React Native](docs/react-native-integration.md) · [iOS (Swift)](docs/ios-integration.md) · [Android (Kotlin)](docs/android-integration.md)
- **Backend & Ops:** [`@kithwire/server`](docs/server-sdk.md) · [Webhooks](docs/webhooks.md) · [Push notifications](docs/push-notifications.md) · [Admin Console](docs/console.md) · [Self-hosting](docs/operations.md)
- **Reference:** [Wire protocol](docs/protocol.md) · [Glossary](CONTEXT.md) · [Performance baseline](docs/performance/2026-10-baseline.md) · [Changelog](CHANGELOG.md)

| Package | Description |
| --- | --- |
| [`packages/gateway`](packages/gateway/) | Gateway server: WebSocket `/ws`, Client REST, Admin API, SQL migrations, and container image |
| [`packages/core`](packages/core/) | `@kithwire/chat-core`: wire contract, client, and framework-free state reducer |
| [`packages/react`](packages/react/) | `@kithwire/chat-react`: web hooks and drop-in channel components |
| [`packages/react-native`](packages/react-native/) | `@kithwire/chat-react-native`: React Native hooks, components, and module overrides |
| [`packages/ios`](packages/ios/) | Native Swift SDK (`KithwireChat`, `KithwireChatUI`) |
| [`packages/android`](packages/android/) | Native Kotlin SDK (`chat-core`, `chat-ui`, `chat-ui-compose`) |
| [`packages/server`](packages/server/) | `@kithwire/server`: typed Admin API client and HMAC webhook verifier |
| [`packages/console`](packages/console/) | Admin Console static bundle served by the gateway at `/console` |
| [`examples`](examples/) | Sample apps for Web, React Native, iOS, and Android, an AI agent adapter, seed scripts, and a load harness |

---

## Architecture & Scale

```mermaid
flowchart LR
  Clients["Clients<br/>Web · React Native · iOS · Android"] <-->|"WebSocket /ws &amp; REST"| Gateway
  Backend["Your Backend"] -->|"Admin API (kithwire_sk_)"| Gateway
  Gateway -.->|"Signed HMAC webhooks"| Backend
  Gateway["Kithwire Gateway<br/>Single Node.js process"] <-->|"Persistence &amp; fan-out"| PG[("PostgreSQL 16")]
  Clients <-->|"Presigned PUT / GET"| S3[("S3 / RustFS")]
```

- **Durable delivery & offline recovery:** Messages are acknowledged only after Postgres commits them. Reconnecting clients catch up on missed history and retry unacknowledged sends safely (`client_msg_id` deduplication).
- **Immediate revocation:** Removed or revoked users stop receiving messages immediately, even on already-open WebSockets.
- **Push notifications:** Add the Firebase credentials of an Application in the Console, and the gateway notifies offline users of new messages on Android, iOS, and the web.
- **Signed webhooks:** HMAC-SHA256 webhooks deliver at-least-once events to your backend, including the offline recipients of each new message.

For internal fan-out mechanics (outbox, `LISTEN`/`NOTIFY` sharding, and connection memory model), see [docs/contributing/architecture.md](docs/contributing/architecture.md).

### Measured Performance

Measured with one **2 vCPU / 2 GB** gateway container and Postgres 16 on 4 dedicated cores ([full baseline report](docs/performance/2026-10-baseline.md#capacity-of-one-gateway)):

| Metric | Measured Result |
| --- | --- |
| Throughput (2,000 active users) | **1,000 msg/s** · ack p99 **58–65 ms** · delivery p99 **76–77 ms** |
| Active concurrent connections | **50,000 busy sockets** at 200 msg/s within latency targets |
| Idle connection headroom | **~98,000** comfortable (~115,000 memory ceiling) |
| Connection setup rate | `WS_MAX_SETUPS_PER_SECOND` admission cap (default `200/s`) |

> **Topology note:** Run one gateway process per deployment. Multiple gateways sharing Postgres deliver persisted messages, but presence, typing, rate limits, and ephemeral agent Streams live in process memory. See [Self-hosting & operations](docs/operations.md) for sizing and production hardening.

---

## Current Status & Roadmap

Kithwire is **pre-1.0** (`v0.3.1`), and [CHANGELOG.md](CHANGELOG.md) marks every breaking change. All client and server SDKs are published to [npmjs.com](https://www.npmjs.com/org/kithwire) (`@kithwire/*`), [Maven Central](https://central.sonatype.com/search?q=io.github.kithwire) (`io.github.kithwire:*`), and Swift Package Manager.

**Planned next:**
- Message reactions, `@mentions`, and threaded reply views (direct replies already work).
- Shared presence, rate limits, and ephemeral Streams across multiple gateways.
- Physical iOS device test coverage alongside the passing simulator and CI suites.

**Out of scope by design:** End-to-end encryption (the gateway and database read messages), voice/video calls, and built-in transactional email. `metadata.visible_to` is a client rendering hint, not an access boundary. See [known limitations](docs/contributing/concerns.md) for the full list.

---

## Development & Contributing

```bash
pnpm verify:fast   # lint, typecheck, DB-free unit tests, WCAG contrast, docs, conformance & OpenAPI
pnpm build
pnpm test          # full Vitest suite (needs local Postgres & RustFS)
pnpm test:scripts  # script & native helper tests
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and contribution guidelines, [SECURITY.md](SECURITY.md) for private vulnerability reporting, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](LICENSE). Copyright 2026 Abhinav Lal and the Kithwire contributors.
