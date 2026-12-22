---
name: kithwire-verify
description: End-to-end verification playbook for Kithwire across the gateway, database, Admin Console, docs site, React Web, React Native, iOS (Swift), and Android (Kotlin). Use it when you implement, review, or release changes, run visual or accessibility QA, or check recovery, security, and cleanup. Always report the exact HEAD, unrun coverage, and missing devices.
---

# Kithwire Verification Skill

Use this skill to verify a Kithwire change with real services on every platform that it affects. The result is evidence for one exact commit, an honest record of the gaps, and a clean machine.

## 1. Exact-Head & Reporting Discipline

1. Record the exact `HEAD` commit SHA (`git rev-parse HEAD`) and the git status before and after the checks.
2. Test every surface that the change touches. Include the error, recovery, and auth paths of each surface.
3. Never claim that a surface passed if you did not run it. Report missing credentials, unavailable devices or simulators, skipped suites, and all other unrun coverage.
4. Save visual evidence in the ignored folder `output/visual/kithwire-verify/<run-id>/`. Redact all tokens, API keys, webhook secrets, and query strings of presigned URLs from logs and reports.

## 2. Fast & Contract Gates (Always Run First)

Run these commands from the repository root with **Node.js 24.9+** and **pnpm 9.15.4**:

```bash
pnpm verify:fast
pnpm test:scripts
```

These results are necessary before you continue:
- **Lint & formatting:** `pnpm lint` reports 0 errors. If native files changed, `scripts/native/check-format.sh swift` or `kotlin` also passes.
- **Typecheck & doc snippets:** `pnpm typecheck` compiles all packages and runs `packages/server/scripts/check-docs.mjs`. `node --test scripts/test/doc-snippets.test.mjs` verifies the TypeScript snippets in the guides and API reference pages.
- **Generated contracts:** `pnpm design:check`, `pnpm conformance:check`, and `pnpm openapi:check` pass. `pnpm design:check` covers token parity, 64 WCAG 2.2 AA contrast pairs, and translucency lint.
- **Docs site build:** `pnpm docs:build` reports 0 broken links or anchors and copies the screenshots from `docs/site/assets/`.

## 3. Real Backend & Storage Setup (Isolated per Run)

Never run the destructive gateway tests against a database that holds user data. Never stop or change unrelated containers.

1. Start disposable Postgres 16 and RustFS services on loopback. If those ports or names are in use, select other ports and give each container a unique run prefix:
   ```bash
   node scripts/dev-credentials.mjs
   docker compose up -d --wait postgres rustfs
   pnpm db:migrate
   pnpm rustfs:setup
   pnpm --filter @kithwire/chat-core build
   pnpm app:create demo Demo
   pnpm example:services   # gateway :3100, demo session backend :3001
   ```
2. Seed and build:
   ```bash
   pnpm seed
   pnpm build
   ```
3. Verify the health of the gateway before you start client tests:
   - `GET /health` returns `200 {"status":"ok"}`.
   - `GET /ready` returns `200` after the write pool, the read pool, and all `LISTEN` lanes connect.
   - `GET /metrics` returns Prometheus metrics. If you set `METRICS_BEARER_TOKEN`, a request without the bearer token returns `401`.
4. Run the gateway integration tests against a dedicated, disposable test database:
   ```bash
   docker compose exec postgres psql -U kithwire -c 'CREATE DATABASE kithwire_test'
   export TEST_DATABASE_URL="postgres://kithwire:kithwire@127.0.0.1:5432/kithwire_test"
   DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate
   pnpm --filter @kithwire/gateway test
   ```

## 4. Visual Screenshot Verification (Mandatory for UI Changes and Releases)

Automated unit and contract tests do not catch stretched badges, collapsed overlays, or oversized controls. Before you merge a UI change or tag a release, capture and visually inspect rendered screenshots for every affected platform.

### Required Capture Matrix
- **Themes:** Capture **Light** and **Dark** themes on every touched surface (Web desktop + `390px` mobile, iOS Simulator, Android Views/Compose, and React Native when touched).
- **States:** Capture realistic populated data (short and long previews, avatars, timestamps, single-digit and `99+` unread badges) plus **empty**, **loading**, and **error** states for every new or edited screen.
- **Storage:** Save captures in `output/visual/kithwire-verify/<run-id>/` (gitignored). When you show screenshots to the user in a browser or remote workspace UI, serve them in a local HTTP preview gallery so every image opens directly.

### Visual Quality Checklist (Inspect Every Image)
- **Badges & pills:** Unread counts and status pills stay tight to their label width. They must not stretch across empty row space when a preview or title is short, and must not clip or deform into flat ellipses.
- **Overlay alignment:** Loading spinners, empty messages, and full-screen error states stay centered inside the visible content area even when the list or table is hidden.
- **Chrome proportions:** Sample-app and navigation controls (theme toggles, headers, sign-out buttons) stay compact and never crowd primary channel or message lists.
- **Typography, spacing & contrast:** Text truncates cleanly with ellipses, avatars align with rows, dividers and badges stay legible in both Light and Dark themes, and bottom composers clear the home indicator and keyboard without stray gaps.
- **Regression lock:** Every visual defect caught during inspection must get an automated layout or geometry assertion (such as badge width bounds or overlay center coordinates) before merge.

## 5. Browser, Admin Console & Docs Site Verification

Test the viewports **`320px`** (also at 200% zoom), **`390px`**, **`768px`**, and **`1440px`**. In each one, test the **Light**, **Dark**, **System**, and **OS Dark + Forced Light** themes, and test `prefers-reduced-motion`:

### Common Layout & Accessibility Assertions
- The page has no horizontal overflow (`scrollWidth <= innerWidth`) and no clipped controls.
- The console shows no errors or unhandled rejections, and no request returns an unexpected 4xx or 5xx response.
- `Tab`, `Shift+Tab`, and `Escape` operate all controls, and each focused control shows a `:focus-visible` ring. A modal traps the focus and restores it on close.
- All images load (`naturalWidth > 0`), and no internal or placeholder text is visible.

### React Web SDK (`examples/web` — both `/connected/:channelId` and `/chat/:channelId`)
- **Delivery & receipts:** Exchange text, replies, edits, and deletes between Alice and Bob. Read receipts advance live and stay after a reload.
- **Edit & send edge cases:**
  - The composer locks while an edit is in flight. If the server rejects the edit, the composer keeps the draft and all text that the user typed.
  - A confirmed message that arrives before a pending or failed send increases the unread count correctly.
  - A failed send keeps its `clientMsgId`, and a retry does not create a duplicate.
- **Rich content:**
  - Upload files, images, and PDFs to S3 (`presign → PUT → commit`). Open the preview modal, and retry a preview that is not available.
  - Click an Action Card, and make sure that both clients show the answer. Verify the `visible_to` hint.
  - Run `pnpm example:stream-demo`. Verify reasoning, activity steps, replacement by the final message, cancellation, and idle expiry.
- **Recovery:** Disconnect and reconnect the client. Verify the banner and the history catch-up. A reader of earlier messages stays in place, and a reader at the bottom follows new messages.

### Admin Console (`/console`)
- **Bootstrap & auth:** The app removes the `#token=…` fragment from the URL before the `POST`. After sign-in, the session stays active across a reload.
- **Secret reveal safety:** Create the **first** API key or webhook from an empty state. The one-time secret dialog stays open when the list refetches and changes from empty to populated.
- **Cross-account isolation:** Switch Operators, and make sure that the app clears all queries of the previous Operator. Only the exact `["me"]` key stays. Include two special cases: `/me` refetches first, and an Application has the name `me`.
- **Audit log & pagination:** Filter by `allow` or `deny`. Pagination stays correct while `hasNextPage` is true. Then open a conversation. The banner shows, and Postgres `audit_events` records `messages.read` fail-closed.
- **RBAC:** Sign in as `viewer`, `moderator`, and `manager` (without `content_read`). None of them can raise grants, enable `include_content`, or issue sessions. The gateway returns `403`.

### Docs Site (`docs/site/dist/`)
- Verify the landing hero and the screenshot tabs (`Web & AI Agents`, `iOS, Android & RN`, `Admin Console`) in the light and dark themes.
- Verify the code tabs for five languages, the copy button, the `<details>` panels, `Cmd/Ctrl+K` search, and the mobile nav drawer.

## 6. React Native Verification

1. **Automated tests & native build:**
   ```bash
   pnpm --filter @kithwire/chat-react-native test
   pnpm --filter @kithwire/example-react-native test
   pnpm --filter @kithwire/example-react-native pods --deployment
   ```
2. **Live simulator journeys (iOS & Android):**
   - **Scroll-to-newest on open:** Open channels with 40+ messages, some with uniform heights and some with mixed heights. Test a cold start, a channel switch, and a reopen. The viewport must show the newest message each time.
   - **Scroll stability & bursts:** Scroll up into the history. New messages must not move the viewport. Then scroll to the bottom, and send single messages and rapid bursts, such as 3–8 messages 100 ms apart. The list must follow each message and stay above the composer.
   - **Rich content & uploads:** Test Action Cards, Agent Streams (`pnpm example:stream-demo`), and the 10 MiB guard in `useUpload`. On Android, change the system font scale, which exercises `RNScreensFragmentFactory` in `MainActivity`.

## 7. Native iOS (Swift) Verification

1. **Format & tests (macOS + Xcode Simulator):**
   ```bash
   scripts/native/check-format.sh swift
   swift test
   xcodebuild -scheme Kithwire-Package -destination 'platform=iOS Simulator,name=<SIMULATOR_NAME>' test
   ```
   - If you edited scroll or layout code, run `ChannelScrollTests` at least 3 times to find timing flakes. Examine `testAnIncomingMessageLeavesAReaderOfEarlierMessagesInPlace` and `testAnEarlierPageIsNotNewsToAReaderOfEarlierMessages` with care.
2. **Live sample & accessibility:**
   - Run `node scripts/native/prepare-samples.mjs` before you build `examples/ios/KithwireSample.xcodeproj`.
   - Verify text, monochrome reply arrows, attachments (Photos/Files, Quick Look, AVPlayer), Action Cards, Agent Streams, and the light and dark palettes.
   - Verify the VoiceOver tree: `accessibilityLabel`, `accessibilityValue`, `accessibilityTraits`, custom actions, and Dynamic Type scaling.

## 8. Native Android (Kotlin) Verification

1. **Make sure that JDK 17 is active** in the shell that runs Gradle and the Android tools. On macOS, run `export JAVA_HOME="$(/usr/libexec/java_home -F -v 17)"`.
2. **Format, unit tests, lint & builds:**
   ```bash
   scripts/native/check-format.sh kotlin
   node scripts/native/prepare-samples.mjs
   export KITHWIRE_TEST_SEED="$PWD/examples/seed-output.json"
   cd packages/android
   ./gradlew :chat-core:test :chat-ui:testDebugUnitTest :chat-ui-compose:compileDebugKotlin :chat-ui:lintDebug :sample:assembleDebug
   ```
   - The API 24 Robolectric tests must pass. A version check must guard each API 26+ call, such as `ValueAnimator.areAnimatorsEnabled()`.
   - The Compose `KithwireChannelScreen` must survive a rotation and an activity recreation without a blank screen.
3. **Live emulator & Espresso:**
   - Forward the ports of **both** the gateway and RustFS, so that presigned URLs work on the emulator:
     ```bash
     adb -s "$ANDROID_SERIAL" reverse tcp:3100 tcp:3100
     adb -s "$ANDROID_SERIAL" reverse tcp:9000 tcp:9000
     ```
   - Install the debug APK and run Espresso:
     ```bash
     ./gradlew :sample:connectedDebugAndroidTest \
       -Pandroid.injected.device.serial="$ANDROID_SERIAL" \
       -Pandroid.testInstrumentationRunnerArguments.class=io.github.kithwire.sample.SimulatorTest#twoClientConversationOnEmulator
     ```
4. **TalkBack accessibility:**
   - Standard Android emulator images do not include TalkBack. Use an AVD that has it, such as a build of `google/talkback` with the service `com.android.talkback/com.android.talkback.TalkBackService`.
   - Verify the spoken announcements in `logcat`, the focus order, and the content descriptions.

## 9. Security, Revocation & Recovery Checks

- **Auth revocation:** Disable a user (`PATCH /admin/v1/.../users/:id`) or revoke the sessions. Open WebSockets must close with `4001`, and later requests must return `403` or `401`.
- **Cross-application isolation:** Send the credentials or channel IDs of Application A to Application B. The gateway must return `404` or `403`.
- **Webhook security:** Verify the HMAC signature, the constant-time comparison, and the timestamp window. With `WEBHOOK_ALLOW_PRIVATE_NETWORKS=false`, the SSRF rules must block loopback, private, and metadata IPs.

## 10. Safe Teardown & Cleanup (Mandatory)

Run the cleanup in a `finally` block, so that it runs after a pass and after a failure:

1. Stop only the processes, Docker containers, and anonymous volumes that this run created.
2. Delete only the disposable simulators, AVDs, temp directories, and sample installs of this run. Remove its `adb reverse` rules with `adb -s "$ANDROID_SERIAL" reverse --remove tcp:<port>`.
3. Revoke the temporary test sessions and API keys. Remove the debug builds of this run that contain credentials.
4. **Never** kill generic `node`, `java`, `adb`, or emulator processes. Never stop or erase a simulator, an AVD, or a Docker container that this run did not create. Never overwrite an existing `.env` or seed file.
5. Verify the cleanup with `docker ps -a`, `lsof`, `xcrun simctl list`, and `adb devices`. Report what you removed and what you kept.
