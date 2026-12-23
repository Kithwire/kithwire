# Kithwire Sample Apps

These apps show the Kithwire SDKs at work. Each one uses the local workspace packages instead of a published version. Thus, the apps are also end-to-end smoke tests against the local gateway.

| App | Package | SDK | Stack |
|---|---|---|---|
| [`examples/web`](web/) | `@kithwire/example-web` | `@kithwire/chat-react` | Next.js 15 App Router |
| [`examples/react-native`](react-native/) | `@kithwire/example-react-native` | `@kithwire/chat-react-native` | Bare RN CLI (iOS + Android) |
| [`examples/scripts`](scripts/) | `@kithwire/example-scripts` | — | Dev seed and local session backend |
| [`examples/eve-channel`](eve-channel/) | `@kithwire/example-eve-channel` | `@kithwire/chat-core` | [Eve](https://eve.dev) `defineChannel` adapter and runnable harness |
| [`examples/shared`](shared/) | `@kithwire/example-shared` | `@kithwire/chat-core` | Seed parser, demo identities, commands, session fetch, and in-memory storage for the other examples |
| [`examples/load`](load/) | `@kithwire/load` | `@kithwire/chat-core` (types) | Load harness: fixtures, scenarios S1–S9, and reports ([README](load/README.md)) |

The web and React Native apps have the same behavior:

- You sign in as one of two seeded users, Alice or Bob, without real authentication.
- The app lists two demo channels: one 1:1 and one group.
- The chat screen uses the SDK hooks directly (`useMessages`, `useTypingIndicator`, `useReadReceipts`, `useConnection*`, `useChannel`, `useUpload`).
- Both apps connect to one gateway (`http://localhost:3100`), so they can chat with each other in real time.

## What the samples demonstrate

- The full path over WebSocket and REST: token provider, transport, client, provider, and hooks.
- Optimistic send, confirmed state, and deduplication.
- File upload through `useUpload`: presign, PUT, and file message.
- The cards of the SDK (`builtinCardRenderers`) and a custom `review.summary` renderer.
- Typing indicators in both directions.
- Read receipts.
- A reconnect banner when the transport drops.
- The use of workspace SDK packages in a monorepo (Next.js transpilation and Metro `watchFolders`).
- **Agent Streams**: Both samples show the live reasoning, activity list, and text of an Agent as a pending bubble. The final message then replaces the bubble. To see this sequence, run `pnpm example:stream-demo`, which connects as `agent-eve`. The web and React Native integration guides explain Streams.

## What the samples do NOT demonstrate

- Push notifications, which need your own Firebase project ([docs/push-notifications.md](../docs/push-notifications.md)). `pnpm example:webhook-receiver` runs a receiver that replies as the seeded Agent.
- Message search UI.
- Custom brand themes. The switch between light, dark, and system modes is built in.
- Real product authentication. The loopback backend accepts a fixed selector for demo users.

For these features, read the guides in [`docs/`](../docs/).

## One-page quickstart

Run these commands from the **repo root**:

```bash
# 1. Install and create/complete/validate private local config
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs   # an existing .env keeps its values and gains what it lacks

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
# Start either or both apps in separate terminals
pnpm example:web                                            # web on :3000
pnpm --filter @kithwire/example-react-native pods --deployment # iOS, first run
pnpm example:rn                                             # Metro
pnpm example:rn:ios                                         # boot iOS sim
```

Open `http://localhost:3000/?user=alice` and `http://localhost:3000/?user=bob` in two tabs. A message goes from one tab to the other and back in less than 1 second. To see delivery across platforms, run the React Native simulator at the same time.

### Watching an Agent Stream

Start the services and one sample. Open the first seeded channel as the first seeded user. Then run:

```bash
pnpm example:stream-demo            # one pass
pnpm example:stream-demo -- --loop  # repeat until Ctrl-C
```

The script connects as `agent-eve` and shows three Streams:

1. The first sends snapshots of reasoning, activity, and text. The final message then replaces the placeholder.
2. The second is cancelled.
3. The third stays open, so you can see the cleanup after a lost connection and the 60 s expiry.

To change the defaults, set `STREAM_DEMO_USER`, `STREAM_DEMO_CHANNEL`, `GATEWAY_URL`, or `STREAM_DEMO_HOLD_MS`.

### Talking to an Agent

Run `pnpm example:eve-harness` to chat with `agent-eve`. The harness uses the real Eve adapter with a scripted stand-in for the Eve session, and it answers each message that you send. Three words start special turns:

- `ask` shows an Agent Input card and waits for your answer.
- `fail` shows a failed turn.
- `cancel` shows a cancelled turn.

For details, see [`docs/eve-integration.md`](../docs/eve-integration.md).

## The seeded Agent

`pnpm seed` also creates one **Agent** participant, in the same way that a product backend does:

| Step | What the seed does | Who does it in production |
|---|---|---|
| Create the user | Creates `agent-eve` with the nickname "Eve" and a robot avatar. | The product backend creates the Kithwire user with its API key. |
| Get its session | Issues a persisted Kithwire session for that application and user. The default lifetime is 7 days. | The product backend requests the session with its API key. |
| Add it to channels | Adds `agent-eve` to both demo channels with `role: "agent"` and `metadata: { agent: true }`. | The product backend calls the participant endpoint of the Admin API. |

The seed does all of this through the Admin API with [`@kithwire/server`](../packages/server/README.md). Its key comes from `KITHWIRE_API_KEY`, or from the ignored file `examples/backend-api-key.json` (mode 0600).

If that file is missing, or if the gateway refuses its key, the seed runs `pnpm apikey:create <app> examples --grants ... --roll` and stores the new secret. You never copy a key by hand, and repeated seeds do not collect old keys. The demo session backend reads the same key on each request.

The seed also writes two ignored files:

- `examples/seed-output.json` stores the sessions for the native samples and CI.
- `examples/seed-public.json` holds identities, channels, and endpoints, but no session. The web and React Native apps bundle only this file:

```json
{
  "applicationId": "demo",
  "users": [{ "id": "alice", "displayName": "Alice" }, "..."],
  "agent": { "userId": "agent-eve", "displayName": "Eve" },
  "channels": ["..."],
  "gatewayUrl": "http://localhost:3100",
  "tokenBackendUrl": "http://localhost:3001"
}
```

The seed keeps the Agent out of `users`, so no sample shows it on the sign-in screen (`findUser`). Sender labels, typing, the native member row, and card answers find names through `findParticipant`. That function covers humans and the Agent, so the messages of `agent-eve` show the name "Eve". The samples draw no avatars, but the gateway stores the robot `profile_url` and returns it in `message.sender`.

To the gateway, the Agent is an ordinary participant. The same rules for membership, rate limits, read receipts, and presence apply. `metadata.agent` affects only the UI, and the SDKs expose it as `Participant.isAgent`. `role` is free text, and `"agent"` is the choice of this sample.

You can run `pnpm seed` again at any time. It updates the demo profiles and sessions and writes both ignored files again. The demo channels and their history stay.

## Choosing a sample

- **Want to see the SDK work fast?** Open [`examples/web`](web/). It starts with `pnpm example:web` and needs no simulator.
- **Need a React Native app?** Open [`examples/react-native`](react-native/). It uses the same hooks as the web sample, with React Native components.
- **Need a backend or integration tests?** Open [`examples/scripts`](scripts/). It shows how a backend creates users and sessions with `@kithwire/server` and an API key ([guide](../docs/server-sdk.md)).

## Troubleshooting

Each sample has its own troubleshooting section:

- [`examples/web/README.md` — CORS, seed, module resolution, CORS_ORIGINS env](web/README.md#troubleshooting)
- [`examples/react-native/README.md` — Metro cache, Pods, duplicate React, LAN IP](react-native/README.md#troubleshooting)

For any other problem, do these checks:

1. **Gateway status**: Run `curl http://localhost:3100/health`. It must return 200.
2. **Postgres status**: Run `docker compose ps` (or `podman ps`).
3. **Seed state**: If you rotated `SESSION_SIGNING_KEYS` or changed the gateway, run `pnpm seed` again.
4. **CORS configuration**: Make sure that `CORS_ORIGINS` includes your web origin. The default is `http://localhost:3000` and `http://127.0.0.1:3000`.

## These samples are not production templates

The samples take shortcuts that a real app must not take:

- They get sessions from the loopback demo backend for fixed demo users, with no login flow.
- They have no analytics or telemetry.
- The React Native sample uses `MemoryCacheAdapter`, so an app restart loses its stored data.
- The seed script creates sample users and channels for local demos; in production, your backend manages users and membership while clients list authorized channels via `GET /chat/v1/channels` or receive channel IDs from your app.

Copy patterns from these samples, but do not start your product from one.

## Native SDK samples

- [Native iOS](ios/README.md): `examples/ios/KithwireSample.xcodeproj` uses the local Swift package products `KithwireChat` and `KithwireChatUI`.
- [Native Android](android/README.md): Gradle `:sample` in `packages/android` uses `chat-core` and `chat-ui`.

Both native samples use the same users, channels, and Agent Stream demo as the web and React Native apps. After `pnpm seed`, run `node scripts/native/prepare-samples.mjs` to write their gitignored credential files. On Android, forward the ports of the gateway and RustFS.

The web, React Native, and Eve samples get new Kithwire sessions from the loopback example backend. In production, replace its fixed demo selector with your own product authentication.
