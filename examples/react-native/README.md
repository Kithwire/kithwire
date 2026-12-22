# @kithwire/example-react-native

This app is a working reference for `@kithwire/chat-react-native`. It is a Bare React Native CLI project for iOS and Android. Metro loads the SDK directly from its TypeScript source.

**This app is a demo, not a production template.** The app bundles the demo identities and channels, but no session, from the ignored file `examples/seed-public.json`. The token provider gets new Kithwire sessions from the loopback demo backend. A real app must authenticate the user before it requests a Kithwire session.

## What it demonstrates

- The setup of `createKithwireClient({ url, getToken })`.
- `KithwireChatProvider` around a native-stack navigator. Its `resolveUserName` reads the name directory of the demo.
- The short path in `ConnectedChatScreen`: one `<KithwireChannel>` connects all channel features. To open channels in this screen, use the switch at the top of the channel list.
- The same conversation in `ChatScreen`, built from the SDK hooks without `createChatFragment`:
  - `useMessages(channelId)` — history, live messages, and optimistic send.
  - `useTypingIndicator(channelId)` — typing in both directions.
  - `useReadReceipts(channelId)` — marks new incoming messages as read.
  - `useConnectionState()` — the reconnect banner.
- Two demo channels, one 1:1 and one group, with Alice and Bob.
- A user selection that `AsyncStorage` keeps, without real authentication.
- The Metro configuration for a pnpm monorepo with `node-linker=hoisted`.
- Custom cards through `CardRegistry`. The app passes the SDK renderers (`builtinCardRenderers`: link preview, action card, Agent Input) and its own `review.summary` card to `cardRenderers` on `KithwireChatProvider`.

## What it does NOT demonstrate

- Push notifications.
- Message search.
- Custom brand themes. The switch between light, dark, and system modes is built in.
- Certificate pinning.
- Real authentication flows.

## Prerequisites

- **macOS with Xcode 15+**, for iOS. If the command-line tools are missing, run `xcode-select --install`.
- **CocoaPods**. Version 1.17.0 wrote the lockfile in the repository.
- **Node 24.9.0 or later and pnpm 9.15.4**.
- **Android Studio** with an AVD, for Android only.
- **Podman or Docker**, for the Postgres and RustFS containers.
- A `.env` file at the repo root, from `node scripts/dev-credentials.mjs`. It holds `SESSION_SIGNING_KEYS` and `CONSOLE_AUTH_SECRET`.

## Run it

Run these commands from the **repo root**:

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
pnpm --filter @kithwire/example-react-native pods --deployment  # first iOS run
pnpm example:rn                                # keep Metro running
# In a third terminal:
pnpm example:rn:ios
#   or: pnpm --filter @kithwire/example-react-native android
```

Select **Alice** or **Bob**, tap a channel, and send a message.

## Chatting between clients

One simulator holds only one user at a time, because `AsyncStorage` belongs to the app. To see live messages between two users, use one of these setups:

- **Simulator and web**: Run the React Native app as Alice, and open `http://localhost:3000/?user=bob` in a browser. A message goes there and back in less than 1 second.
- **Two simulators**: Find a second simulator with `xcrun simctl list devices` and start it with `xcrun simctl boot <udid>`. Install the app on it with `pnpm example:rn:ios --simulator "iPhone 15 Pro"`. Sign in as Alice on one simulator and as Bob on the other.
- **Simulator and physical device**: See the section on the LAN IP below.

## Android release builds

Gradle signs debug builds with `android/app/debug.keystore`, whose key and passwords are public. Release builds never use that keystore, so `assembleRelease` makes an unsigned APK by default.

To sign a release build, supply your own keystore through these Gradle properties, in `~/.gradle/gradle.properties` or with `-P`:

- `KITHWIRE_SAMPLE_RELEASE_STORE_FILE`
- `KITHWIRE_SAMPLE_RELEASE_STORE_PASSWORD`
- `KITHWIRE_SAMPLE_RELEASE_KEY_ALIAS`
- `KITHWIRE_SAMPLE_RELEASE_KEY_PASSWORD`

## Physical device / LAN IP

In `examples/seed-public.json`, `gatewayUrl` defaults to `http://localhost:3100` and `tokenBackendUrl` to `http://localhost:3001`. On a physical phone, `localhost` is the phone itself. The demo session backend also listens only on `127.0.0.1:3001`.

1. To find your LAN IP on macOS, run `ipconfig getifaddr en0`.
2. Forward port 3001, or set `KITHWIRE_TOKEN_BACKEND_URL` to a session endpoint that the phone can reach.
3. In the `.env` file at the repo root, set `CORS_ORIGINS=*` or the origin of your device.
4. Start `pnpm example:services`.
5. Run the seed with both URLs:

```bash
KITHWIRE_GATEWAY_URL=http://192.168.1.42:3100 KITHWIRE_TOKEN_BACKEND_URL=http://192.168.1.42:3001 pnpm seed
```

6. Restart Metro with `pnpm example:rn -- --reset-cache`, so that it loads the new JSON file.

## Demoing the features

- **Optimistic send**: Send a message. It appears at once with `· sending` and changes to `· sent` on acknowledgment.
- **Reconnect banner**: Stop `pnpm example:services`. A yellow banner appears. Start the process again, and the banner goes away.
- **Typing indicator**: Start to type as Alice. Bob sees `"Alice is typing…"` below the message list.
- **Read receipts**: Scroll new messages into view. The app marks the latest incoming message as read automatically.
- **Custom cards**: Send `/link` for a link preview card, or `/action` for an action card with buttons. All participants see both cards.
- **Cards for one user**: Send `/action-for` to set `metadata.visible_to` to yourself alone. The other screen then shows nothing for that card.
- **Cross-platform**: Run `pnpm example:web` and chat between the iOS simulator and a browser tab.

`metadata.visible_to` is a display hint, not access control. The gateway still sends the message to every member of the channel. For private content, use a channel that has only the correct members.

The card code is in `src/cards/`, and `App.tsx` registers the renderers.

## Troubleshooting

**"Unable to resolve module @kithwire/chat-react-native" or similar**
Metro watches the repo root and the hoisted `node_modules/`. If you added a workspace dependency, restart Metro with `pnpm example:rn -- --reset-cache`. If the error stays, run `rm -rf node_modules && pnpm install` at the repo root.

**Duplicate React / "Hooks can only be called inside the body of a function component"**
Metro loaded two copies of React. Make sure that `node_modules/react` exists only at the repo root, where pnpm hoists it. `examples/react-native/node_modules/react` must be absent or a symlink. Then clear the caches with `watchman watch-del-all && rm -rf /tmp/metro-* && pnpm example:rn -- --reset-cache`.

**CocoaPods reports a lockfile mismatch**

Run `pnpm install --frozen-lockfile` from the repo root before you install pods. Then run `pod install --deployment` from `examples/react-native/ios`. Keep the lockfile from the repository, so that CocoaPods can verify the exact versions and the podspec checksums.

The [React Native 0.85.0 patch](../../patches/react-native@0.85.0.patch) keeps checkout paths out of those checksums. It uses the upstream release URLs for the two prebuilt pods and finds the Hermes compiler relative to `PODS_ROOT` in Xcode.

When you upgrade React Native, check if the patch is still necessary. Run `pod install` to change the lockfile only when you intend to change a dependency. Then review the diff, and test `--deployment` in a second checkout.

**"ECONNREFUSED" on app start**
The gateway does not run. Start it with `pnpm example:services` from the repo root.

**"Missing authorization header" / 401 from the gateway**
The demo session backend has no valid API key. It returns 503 until `pnpm seed` stores a key. A revoked key, or a key from another database, has the same effect. Run `pnpm seed` again with the `.env` file that the gateway reads. This creates or rolls the key. Then restart Metro with `--reset-cache`.

**Messages show up on web but not in RN (or vice versa)**
If the web tab fails, look for CORS errors in the gateway logs. If the React Native app fails, look at `connectionState` on the chat screen. If it stays at `connecting`, the WebSocket URL is wrong. On a physical device, the usual cause is `localhost`.

**iOS simulator can't find the Metro bundler**
A simulator shares the network of its host, so `localhost:8081` normally works. If it does not, run `npx react-native start --host 127.0.0.1` and reload the app.

## File tour

```
examples/react-native/
├── App.tsx                     Root — picker + KithwireChatProvider + stack navigator
├── index.js                    AppRegistry entrypoint (scaffolded)
├── metro.config.js             Monorepo-aware watchFolders + hoisted node_modules
├── package.json                Workspace deps: RN SDK, Navigation, AsyncStorage, safe-area
├── tsconfig.json               strict + noUncheckedIndexedAccess
├── android/                    Bare RN Gradle project (scaffolded; release builds are unsigned unless you supply a keystore)
├── ios/                        Bare RN Xcode project (scaffolded — Pods added on `pnpm pods`)
└── src/
    ├── seed.ts                 Typed accessor for examples/seed-public.json
    ├── navigation.ts           RootStackParamList types
    ├── useCurrentUser.ts       AsyncStorage-backed "who am I" hook
    ├── platform-services.ts    The SDK's native file, clipboard, media and notification services
    ├── snippets/               The code blocks of the SDK guide and README, typechecked with the app
    ├── cards/
    │   └── ReviewSummaryCard.tsx Handwritten `review.summary` renderer
    └── screens/
        ├── PickerScreen.tsx    Sign in as Alice / Bob
        ├── ChannelListScreen.tsx   Live channel list (<KithwireChannelList> + useTotalUnreadCount)
        ├── ConnectedChatScreen.tsx  The conversation as one <KithwireChannel>
        ├── ChatScreen.tsx      Composes useMessages + useReadReceipts + useConnectionState
        └── chat/               The chat screen's parts: composer (typing, upload, pickers),
                                message row, header participants, read marking, scroll follow
```

## Related

- [React Native integration guide](../../docs/react-native-integration.md) — The full guide to the React Native SDK.
- [`examples/web/`](../web/) — The same sample for Next.js, with `@kithwire/chat-react`.
- [`packages/react-native/`](../../packages/react-native/) — The React Native SDK package.

The web, React Native, and Eve samples get new Kithwire sessions from the loopback example backend. In production, replace its fixed demo selector with your own product authentication.
