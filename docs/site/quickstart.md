# Quickstart

Start a local Kithwire gateway, seed a demo application, and send messages between two browser tabs. In less than five minutes, you can see real-time delivery, Action Cards, and durable history at work.

**Prerequisites:** Docker with Compose, Node.js 24.9+, and pnpm 9.15.4. Run every command from the repository root, because the sample apps use the packages in this workspace.

## 1. Start backing services

Kithwire needs two services: Postgres for data and real-time fan-out, and RustFS for S3-compatible file uploads. Install the dependencies, generate local signing secrets, and start both services:

```bash
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs
docker compose up -d --wait postgres rustfs
pnpm db:migrate
pnpm rustfs:setup
```

> Keep `.env` private. `dev-credentials.mjs` writes `SESSION_SIGNING_KEYS` and `CONSOLE_AUTH_SECRET` and preserves any values you already set.

## 2. Start the gateway

Build the client core and create the `demo` application. Then start the gateway (`:3100`) and the demo session service (`:3001`):

```bash
pnpm --filter @kithwire/chat-core build
pnpm app:create demo Demo
pnpm example:services
```

Keep this terminal open.

## 3. Seed and launch the web client

In a second terminal, seed the users, an AI agent, and the channels. Then build and start the Next.js sample:

```bash
pnpm seed
pnpm build
pnpm example:web
```

Open [Alice](http://localhost:3000/?user=alice) and [Bob](http://localhost:3000/?user=bob) in two browser tabs. Select **Alice & Bob** in each tab.

## 4. Verify end-to-end behavior

1. **Delivery & receipts:** Send a message as Alice. Bob receives it live, and Alice's bubble changes to **Read**.
2. **Action Cards:** Send `/action` as Bob, then click **Accept** as Alice. Both tabs show the answered state.
3. **Durability:** Reload Bob's tab. The history and the card state stay the same.
4. **Agent Streams (optional):** Run `pnpm example:stream-demo`. Live reasoning, tool steps, and text stream into the open channel.

<details>
<summary>Check with curl without a browser</summary>

```bash
curl http://localhost:3100/health
TOKEN=$(curl -s http://localhost:3001/session -H 'Content-Type: application/json' -d '{"user_id":"alice"}' | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).token')
curl -H "Authorization: Bearer $TOKEN" http://localhost:3100/session
```

</details>

## Next steps

- **Wire your backend:** Replace the demo session service with an auth route in your own backend. The [Server SDK](../server-sdk.md) issues the session tokens.
- **Integrate a client SDK:** Follow the guide for [React](../react-web-integration.md), [React Native](../react-native-integration.md), [iOS](../ios-integration.md), or [Android](../android-integration.md). To match your brand, change the tokens in [Theming & tokens](../design/standard-theme.md#sdk-usage).
- **Deploy to production:** Read [Self-hosting](../operations.md) for TLS, database roles, key rotation, and sizing.

<details>
<summary>Stop local services</summary>

Press `Ctrl+C` in both terminals, then stop the containers. The local volumes keep your data:

```bash
docker compose stop postgres rustfs
```

</details>
