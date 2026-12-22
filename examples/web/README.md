# @kithwire/example-web

This app is a working reference for `@kithwire/chat-react`. It is a Next.js 15 App Router project that shows the main flows of the web SDK.

**This app is a demo, not a production template.** The build embeds the demo identities and channels, but no session, from the ignored file `examples/seed-public.json`. The token provider gets new Kithwire sessions from the loopback demo backend. A real app must authenticate the user before it requests a Kithwire session.

## What it demonstrates

- The setup of `createKithwireClient({ url, getToken, storage })`.
- `KithwireChatProvider` inside a Next.js client boundary. Its `resolveUserName` reads the name directory of the demo.
- The short path at `/connected/:channelId`: one `<KithwireChannel>` connects all channel features.
- The same conversation at `/chat/:channelId`, built from the SDK hooks without `ChatUI`:
  - `useMessages(channelId)` — history, live messages, and optimistic send.
  - `useTypingIndicator(channelId)` — typing in both directions.
  - `useReadReceipts(channelId)` — marks messages as read on scroll.
  - `useConnectionState()` — the reconnect banner.
- Two demo channels, one 1:1 and one group, with Alice and Bob.
- A user picker that keeps its choice in `localStorage`, without real authentication.
- Custom cards through `CardRegistry`. The app passes the SDK renderers (`builtinCardRenderers`: link preview, action card, Agent Input) and its own `review.summary` card to `cardRenderers` on `KithwireChatProvider`.

## What it does NOT demonstrate

- Push notifications.
- Message search.
- Custom brand themes. The switch between light, dark, and system modes is built in.
- Real authentication flows.

## Prerequisites

- Podman or Docker, for the local Postgres and RustFS containers.
- Node 24.9.0 or later and pnpm 9.15.4.
- A `.env` file at the repo root, from `node scripts/dev-credentials.mjs`. It holds `SESSION_SIGNING_KEYS` and `CONSOLE_AUTH_SECRET`, and the gateway does not start without them.

## Run it

Run these commands from the repo root:

```bash
# 1. Install and create/validate private local config
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs
# Existing checkout: node scripts/dev-credentials.mjs --check

# 2. Start infrastructure, migrate, and bootstrap the demo application
docker compose up -d postgres rustfs  # or podman compose up -d postgres rustfs
pnpm db:migrate
pnpm rustfs:setup
pnpm --filter @kithwire/chat-core build
pnpm app:create demo Demo

# 3. Gateway + local session backend (keep running)
pnpm example:services

# 4. In another terminal, seed (creates the example backend's API key) before building workspace examples
pnpm seed
pnpm build
pnpm example:web                     # web on :3000
```

Open `http://localhost:3000` and select **Alice** or **Bob**.

To use both users in the **same** browser profile, open two tabs:

- `http://localhost:3000/?user=alice`
- `http://localhost:3000/?user=bob`

The `?user=` parameter overrides `localStorage`, so each tab keeps its own user. Without it, both tabs share one user, because `localStorage` belongs to the origin and not to the tab. A private window also works.

Type a message in one tab. It appears in the other tab within 1 second.

## Demoing the features

Open two tabs side by side:

- **Typing indicator**: Start to type in one tab. The other tab shows `"Alice is typing…"`.
- **Read receipts**: Scroll new messages into view in one tab. The read receipt changes in the tab of the sender.
- **Reconnect banner**: Stop the `pnpm example:services` process. Both tabs show a yellow banner. Start the process again, and the banner goes away.
- **Optimistic send**: Send a message while connected. It appears at once as `sending` and then changes to `sent`. While the reconnect banner shows, the composer is disabled.
- **Custom cards**: Send `/link` for a link preview card, or `/action` for an action card with buttons. All participants see both cards.
- **Cards for one user**: Send `/action-for` to set `metadata.visible_to` to yourself alone. The other screen then shows nothing for that card.
- **Cross-client**: Run the React Native sample (`pnpm example:rn:ios`) and chat between the browser and the iOS simulator.

`metadata.visible_to` is a display hint, not access control. The gateway still sends the message to every member of the channel. For private content, use a channel that has only the correct members.

The card code is in `app/cards/`, and `app/providers.tsx` registers the renderers.

## Troubleshooting

**"Missing examples/seed-public.json" error at Next build time**
`next.config.mjs` reads the seed file when Next loads its configuration. Run `pnpm seed` from the repo root first.

**"Cannot find module '@kithwire/chat-react/dist/index.js'"**
The SDK packages build to `dist/` with tsup, and `main` in `package.json` points there. Run `pnpm build` at the repo root before you start the sample. Turbo builds `@kithwire/chat-core` first and then `@kithwire/chat-react`.

To change the SDK while the sample runs, run `pnpm --filter @kithwire/chat-react dev` in a third terminal. It rebuilds the SDK on each change.

**"ECONNREFUSED" when the page loads**
The gateway does not run. Start it with `pnpm example:services` from the repo root.

**"Missing authorization header" from the gateway**
The browser reaches the gateway but sends no JWT. The usual cause is a demo session backend without a valid API key. The backend returns 503 until `pnpm seed` stores a key. A revoked key, or a key from another database, has the same effect. Run `pnpm seed` again to create or roll the key.

**"Role 'kithwire' does not exist"**
Another Postgres server on port 5432 of your computer receives the connections for the container. Stop that server (for example, `brew services stop postgresql@16`), or change the port mapping in `docker-compose.yml`.

**"CORS policy" errors in the browser console**
The gateway allows `http://localhost:3000` by default. If the web sample uses another port, set `CORS_ORIGINS` in the root `.env` before you start `pnpm example:services`. The value is a comma-separated list of origins, or `*`.

## File tour

```
examples/web/
├── next.config.mjs           Loads seed-public.json at build time, transpiles workspace deps
├── app/
│   ├── layout.tsx            Root HTML layout
│   ├── globals.css           Self-contained CSS (no Tailwind dependency)
│   ├── seed.ts               Typed accessor for the embedded seed
│   ├── cards/
│   │   └── ReviewSummaryCard.tsx Handwritten `review.summary` renderer
│   ├── providers.tsx         Client boundary — picker + KithwireChatProvider + card registration
│   ├── shell.tsx             Sidebar + channel list
│   ├── welcome.tsx           Empty state on `/`
│   ├── visual-review/        Local component review page (no gateway)
│   └── (chat)/
│       ├── layout.tsx        Providers + shell once for every chat route, so switching channels keeps the client and its WebSocket
│       ├── page.tsx          Home route
│       ├── chat/[channelId]/
│           ├── page.tsx          Chat route (awaits params per Next 15)
│           ├── chat-screen.tsx   Composes useMessages + useReadReceipts + useConnectionState + useChannel
│           ├── chat-header.tsx   Channel name and members
│           ├── message-row.tsx   One message with sender, Agent badge and delivery status
│           ├── composer.tsx      useTypingIndicator (outgoing) + useUpload
│           └── use-read-marking.ts  Marks read what is on screen while the page is visible
│       └── connected/[channelId]/
│           ├── page.tsx              Connected route
│           └── connected-screen.tsx  The same conversation as one <KithwireChannel>
├── snippets/                 The code blocks of the SDK guide and READMEs, typechecked with the app
```

## Related

- [React Web integration guide](../../docs/react-web-integration.md) — The full guide to the web SDK.
- [`examples/react-native/`](../react-native/) — The same sample for React Native, with `@kithwire/chat-react-native`.
- [`packages/react/`](../../packages/react/) — The React web SDK package.

The web, React Native, and Eve samples get new Kithwire sessions from the loopback example backend. In production, replace its fixed demo selector with your own product authentication.
