# Repository structure

## Directory Tree

```
kithwire/                                  # Monorepo root
├── packages/
│   ├── core/                           # @kithwire/chat-core — protocol, client, shared SDK logic
│   │   ├── conformance/                # Generated: fixtures.json (vectors, frames), fuzz-corpus.json (404 server-frame texts)
│   │   └── src/
│   │       ├── protocol/
│   │       │   ├── frames.ts           # ClientFrame + ServerFrame unions, MessageWire, AttachmentWire, closed sets (STREAM_KINDS, …)
│   │       │   ├── decode-server-frame.ts # decodeServerFrame(), FrameDecodeError, SERVER_FRAME_TYPES
│   │       │   ├── server-frame-shapes.ts # One shape per server frame type (mapped type: a new type without one does not compile)
│   │       │   ├── server-frame-schemas.ts # JSON Schemas derived from the shapes (exported to native)
│   │       │   ├── limits.ts           # MESSAGE_CONTENT_MAX, METADATA_MAX_BYTES, Stream caps, SYNC_BATCH_MAX, MESSAGE_PAGE_MAX, DEFAULT_STREAM_IDLE_MS
│   │       │   ├── client-actions.ts   # CLIENT_ACTIONS — the policy action catalog
│   │       │   ├── message-id.ts       # isWireMessageId, WIRE_ID_PATTERN
│   │       │   ├── websocket-protocols.ts # WS_PROTOCOL ("kithwire"), WS_TOKEN_PROTOCOL_PREFIX
│   │       │   ├── sync-recovery.ts    # SYNC_RECOVERY_CLOSE_CODE (1011), syncRecoveryReason/Channel ("sync:<uuid>")
│   │       │   ├── well-formed-text.ts # isWellFormedText (no lone surrogates)
│   │       │   ├── validation.ts       # UUID_RE, isUuid
│   │       │   └── errors.ts           # ErrorCodes, ErrorCode
│   │       ├── client/
│   │       │   ├── types.ts            # ChatClient interface
│   │       │   ├── chat-client-impl.ts # ChatClientImpl — composes the collaborators below
│   │       │   ├── chat-event-source.ts, chat-events.ts # The on* half of ChatClient over one typed bus
│   │       │   ├── frame-handler.ts    # handleServerFrame — one case per server frame
│   │       │   ├── pending-acks.ts     # Sends awaiting message.ack/card.ack, deadlines, 4090 settlement
│   │       │   ├── sync-cursors.ts     # Newest id per channel, buildSyncRequests, advance check
│   │       │   ├── recovery-journal.ts, recovery-coordinator.ts, recovery-request.ts, reconcile-recovery.ts # Latest-page recovery
│   │       │   ├── stream-expiry.ts    # Idle timers of received Streams
│   │       │   ├── read-outbox.ts      # Newest unsent read position per channel
│   │       │   ├── session.ts          # Connect steps, kithwire_meta, clearKithwireStorage, websocketUrl
│   │       │   ├── outgoing.ts         # localMessage, messageSendFrame
│   │       │   ├── http.ts             # HttpClient (REST, refresh-once, injected fetch)
│   │       │   ├── normalize.ts        # Wire → domain (normalizeMessage, normalizeChannel, normalizeMessageId)
│   │       │   ├── errors.ts, auth-error.ts # Typed errors
│   │       │   ├── deps.ts, options.ts # ClientDeps (timers, now, uuid, fetch, reportError), ChatClientOptions
│   │       │   ├── connection-state.ts # nextConnectionState, CONNECTION_EVENTS
│   │       │   └── message-state.ts    # nextMessageState
│   │       ├── collection/             # messageReducer (+ transitions), createChannelMessages, createChannelStreams, stream snapshots, isEdited
│   │       ├── channel/                # trackChannel (useChannel), participant changes
│   │       ├── cards/                  # CardRegistry, buildCardRenderProps, CardActionError, parseActionOptions, isVisibleTo
│   │       ├── url/web-url.ts          # parseWebUrl, isHttpUrl
│   │       ├── attachments/            # createAttachmentUrls (re-signing, injected clock), attachmentKind, file labels
│   │       ├── timeline/message-timeline.ts # buildTimeline (visibility, grouping, day separators, keys)
│   │       ├── testing/                # @kithwire/chat-core/testing: FakeChatClient, held replies, makeMessage, fuzzParameters; arbitraries.ts
│   │       ├── pubsub/index.ts         # createPubSub — isolated subscribers
│   │       ├── queue/offline-queue.ts  # OfflineQueue
│   │       ├── storage/                # CacheStorage, MemoryCacheAdapter
│   │       ├── transport/              # Transport, WebSocketTransport, socket factory (TransportSocket)
│   │       ├── types/                  # Channel, Message, Stream, Card, User domain types; MESSAGE_TYPES
│   │       ├── utils/                  # calcMessageGrouping, isSameLocalDay, getMessageType
│   │       └── index.ts                # Package public API
│   │
│   ├── gateway/                        # @kithwire/gateway — HttpApi REST, /ws, PgListener fan-out, repositories (Effect)
│   │   ├── sql/                        # 001 schema, 002 NOTIFY triggers, 003 indexes, 004/005 message.updated trigger (8KB guard), 006 applications/users/sessions/policy + kithwire_membership/kithwire_auth/kithwire_control, 007 client_msg_id per sender + attachments index, 008 no default application, 009 indexed search vector, 010 durable message outbox, 011 dispatch watermarks, 012 shard cutover, 013 api_keys + audit actors (drops service_nonces), 014 Operators (Better Auth tables, operator_roles), 015 channel_activity, 016 Admin list indexes, 017 webhooks, 018 upload_reservations, 019 users.rate_limit_multiplier (check NOT VALID) + kithwire_users, 020 validates that check, 021 participant change marks, membership activations + membership_deletion_watermark, 022 inbox indexes, 023 push notifications
│   │   ├── openapi.json                # Generated from RestApi (pnpm openapi:generate; checked in CI)
│   │   ├── scripts/                    # migrate.ts, gateway-role.ts (pnpm db:gateway-role: the gateway's DML-only Postgres role), app-create.ts, apikey-create.ts (pnpm apikey:create, --roll), operator-reset-password.ts, webhook-secrets.ts (pnpm webhooks:secrets, --reseal; Firebase private keys too), auth-decoders.ts (for root scripts), openapi.ts, schemathesis/ (run.ts, hooks.py)
│   │   ├── src/
│   │   │   ├── index.ts                # Process edge: .env, loadConfig, Layer.launch(gatewayProgram) under NodeRuntime.runMain
│   │   │   ├── gateway-program.ts      # The whole gateway as one layer; layer order is shutdown order
│   │   │   ├── gateway.ts              # startGateway() for the tests; idempotent stop()
│   │   │   ├── gateway-layer.ts        # The one place services are wired
│   │   │   ├── config.ts               # Config, CONFIG_DEFAULTS, GatewayConfig, loadConfig (the only env reads)
│   │   │   ├── auth/
│   │   │   │   ├── access.ts           # Access — require / delivery, deliveryDecision, memberCapabilities
│   │   │   │   ├── policy.ts           # Policy and ChannelStatus schemas, capabilities, authorize, identityKey
│   │   │   │   ├── session-auth.ts     # SessionAuth — verify / decode a session token; AuthDenied
│   │   │   │   ├── keys.ts             # SigningKeys schema, issueSessionToken, decodeSessionToken
│   │   │   │   ├── admin-access.ts     # AdminActor (ApiKeyActor | OperatorActor), adminDecision, auditActor
│   │   │   │   ├── admin-actions.ts    # Action catalog: KEY_GRANTABLE_ACTIONS, OWNER_ONLY_ACTIONS, ROLE_ACTIONS
│   │   │   │   ├── api-key-secret.ts, api-key-usage.ts # kithwire_sk_ secrets and their SHA-256; ApiKeyUsage (last_used_at)
│   │   │   │   ├── operators/          # operator-auth.ts (OperatorAuth: Better Auth + its pg pool), operator-auth-options.ts, client-address.ts (sign-in client address: TCP peer, trusted proxies), owner-bootstrap.ts, set-password-token.ts
│   │   │   │   ├── secret-json.ts      # decodeSecretJson, SecretKey, KeyedRecord
│   │   │   │   ├── secret-rules.ts     # secretProblem, optionalSecretProblem, PUBLISHED_SECRETS: the one rule for signing keys, the Console secret and the metrics token (imports nothing; setup scripts load it; test/committed-secrets.test.ts keeps the list complete)
│   │   │   │   ├── identifiers.ts      # APPLICATION_ID, USER_ID, UUID, OPERATOR_EMAIL
│   │   │   │   ├── authorization-snapshots.ts, generation-cache.ts, key-generations.ts # Member-budgeted LRU authority and epoch/key fences
│   │   │   │   ├── revoked-sessions.ts, revocation.ts, setup-limits.ts # Ingress denial, sweep state and shared setup margin
│   │   │   │   └── resource-bindings.ts # Parent and read references belong to the channel
│   │   │   ├── db/
│   │   │   │   ├── postgres-client.ts, pg-codecs.ts, columns.ts, repository-call.ts # Write/read/dispatcher pools, int8 codec, shared columns, defect/timeout/timing wrapper
│   │   │   │   ├── identities.ts, identity-queries.ts # IdentityRepository (applications, users)
│   │   │   │   ├── admin-audit-log.ts  # AdminAuditLog — audit_events rows and the audit list
│   │   │   │   ├── api-keys.ts, api-key-queries.ts # ApiKeyRepository
│   │   │   │   ├── applications.ts     # ApplicationRepository (Admin create, read, settings)
│   │   │   │   ├── webhook-endpoints.ts, webhook-deliveries.ts # Webhook endpoints (sealed secrets, subscription boundary) and delivery intent/history (expand, claim, handoff, outcome, expire, prune)
│   │   │   │   ├── push-configs.ts, push-devices.ts, push-deliveries.ts # Firebase credentials (sealed), registered devices, and pushes owed (expand, claim, finish, retry, expire)
│   │   │   │   ├── operators.ts, operator-queries.ts # OperatorRepository (Operators, roles, owner)
│   │   │   │   ├── admin-users.ts, admin-channels.ts, keyset-page.ts # Admin directory lists (channels by channel_activity)
│   │   │   │   ├── sessions.ts         # SessionRepository
│   │   │   │   ├── channels.ts, participants.ts # ChannelRepository, ParticipantRepository
│   │   │   │   ├── messages.ts, message-queries.ts, message-row.ts, message-batches.ts, message-search.ts # MessageRepository (reads, writes, search with its statement timeout), page and sync batching
│   │   │   │   ├── attachments.ts, read-receipts.ts
│   │   │   │   ├── upload-reservations.ts # UploadReservationRepository (reserve under the user's budget, find, recordCopy, unattached, removeExpired); upload-reservation-queries.ts holds its statements and the one that consumes a reservation into an attachment
│   │   │   │   └── pg-listener.ts, listener-session.ts, listener-feeds.ts, listener-gap.ts, membership-gap.ts # PgListener; gap reads of message channels and memberships
│   │   │   ├── fanout/
│   │   │   │   ├── message-outbox.ts, outbox-wake.ts, outbox-recovery.ts # Atomic claimed dispatch, local commit wakes, bounded progress observations
│   │   │   │   ├── notifier.ts         # notifierLayer — decodes and routes NOTIFY; holds kithwire_membership
│   │   │   │   ├── notify-topics.ts    # 256 msg_s00–msg_sff shards, kithwire_membership, kithwire_auth, kithwire_control, kithwire_users
│   │   │   │   ├── notification-payloads.ts # Schemas of the NOTIFY payloads
│   │   │   │   ├── message-fanout.ts, message-completion.ts, message-frames.ts, attachment-frames.ts # message.new / message.updated
│   │   │   │   ├── membership-fanout.ts # participant.* frames with the stored row
│   │   │   │   ├── membership-catchup.ts # catch-up of newly joined sockets from joined_at
│   │   │   │   ├── membership-recovery.ts # missed memberships reconciled with the stored rows
│   │   │   │   └── membership-order.ts # MembershipOrder — ingress sequence, recovery barriers, reconnect floor, per-membership lock
│   │   │   ├── observability/          # metrics.ts (Metrics, registerGauge, countFrame), json-logger.ts, request-context.ts, failure-cause.ts
│   │   │   ├── presence/presence.ts    # Presence — online at once, offline after the grace
│   │   │   ├── push/                   # credentials.ts (service account, sealing), notification.ts (text, FCM message), fcm-client.ts (FcmClient: access tokens, send), delivery.ts, delivery-worker.ts, wake.ts
│   │   │   ├── rate-limit/             # limiter.ts (GcraLimiter), rate-limiters.ts (RateLimiters), user-rate-limits.ts (per-user multipliers)
│   │   │   ├── rest/
│   │   │   │   ├── api/                # api.ts (RestApi), one *-api.ts group per area (admin-*-api.ts for /admin/v1), authorization.ts, admin-authorization.ts, admin-pages.ts, rest-errors.ts, wire-schemas.ts, request-of.ts
│   │   │   │   └── server/             # rest-routes.ts, readiness.ts (GET /ready), *-handlers.ts (admin-*-handlers.ts for /admin/v1), authorization-layer.ts, admin-authorization-layer.ts, admin-actor.ts, admin-request.ts (ADMIN_ENDPOINT_ACTIONS), admin-audit.ts, admin-cursors.ts, operator-auth-route.ts (/api/auth), console-route.ts + console-headers.ts (/console), channel-members.ts, message-bodies.ts, cors.ts, error-responses.ts
│   │   │   ├── s3/                     # object-storage.ts (ObjectStorage: presign, head, copy, remove), storage-keys.ts (upload and attachment key contract), upload-cleanup.ts (the fiber that deletes what expired upload reservations leave)
│   │   │   ├── user-profile/user-profiles.ts # UserProfiles — stored Kithwire users
│   │   │   ├── webhooks/               # delivery.ts, delivery-worker.ts, destination.ts (SSRF rules), transport.ts, events.ts, signature.ts, secrets.ts, secret-rotation.ts, wake.ts
│   │   │   ├── validation/
│   │   │   │   ├── schemas.ts          # frameSchemas (Ajv), validFrame, isStorableText, metadata cap and nesting, body rules
│   │   │   │   └── upload-policy.ts    # Extensions, size limits, served content types (ALLOWED_EXTENSIONS also exported to native)
│   │   │   └── ws/
│   │   │       ├── gateway-http-server.ts # Node HTTP ownership; REST through NodeHttpServer.makeHandler
│   │   │       ├── upgrade-handler.ts, socket-runtime.ts # Direct upgrades; one FiberSet runtime
│   │   │       ├── connection-record.ts, connection-setup.ts, connection-registration.ts # Sole connection owner and explicit release
│   │   │       ├── connection.ts, connection-events.ts, session-expiry.ts # Transport contract, presence, one expiry heap
│   │   │       ├── web-socket-transport.ts # Ping loop and the shutdown drain
│   │   │       ├── connection-slots.ts, connection-admission.ts # User slots and setup rate/concurrency
│   │   │       ├── upgrade-credentials.ts, handshake.ts, setup-deadline.ts, setup-attempt.ts # Validation, credentials and bounded setup
│   │   │       ├── heartbeat-web-socket.ts # HeartbeatWebSocket (pongs, per-tick corking), HeartbeatSockets
│   │   │       ├── connections.ts, connection-registry.ts, authorization-generations.ts # Connections
│   │   │       ├── membership-recheck.ts  # setup's membership reads (makeMembershipLoad; makeMembershipRecheck reconciles the registered socket)
│   │   │       ├── frame-decoder.ts, frame-receiver.ts, frame-dispatcher.ts, frame-handlers.ts, protocol-errors.ts
│   │   │       ├── broadcast-delivery.ts, recipient-decision.ts, state-delivery-recovery.ts, recovery-book.ts, state-families.ts
│   │   │       ├── session-revocation.ts, revocation-ingress.ts, pending-revocations.ts # kithwire_auth
│   │   │       ├── capability-refresh.ts, pending-capabilities.ts # kithwire_control, channel.capabilities
│   │   │       ├── typing.ts, streams.ts # Timer services
│   │   │       └── handlers/           # guards.ts (requireWithinRateLimit), message-send.ts, message.ts, card.ts, stream.ts, typing.ts, read.ts, sync.ts
│   │   └── test/                       # Vitest: black-box suites against the real gateway program, Effect service tests, property tests
│   │       ├── *.test.ts, *.properties.test.ts # One file per behaviour
│   │       ├── fuzz/                   # frames.fuzz, rest.fuzz (every run); *.nightly.fuzz (chaos, raw framing, handshake, model; FUZZ_NIGHTLY=1); frame-fuzzer.ts
│   │       ├── integration/            # e2e.test.ts (WS + REST flow), upload.test.ts (real RustFS PUT), upload-finalization.test.ts (reservations: what a file message can attach, the copy it serves, races, budgets, tenants)
│   │       ├── fixtures/console/       # Minimal Console export, the default CONSOLE_DIR of every test gateway
│   │       └── helpers/                # gateway.ts, database.ts, delivery-fixture.ts, membership-fixture.ts, statement-probe.ts, idle.ts, identity-fixture.ts, admin-auth.ts (API keys), operators.ts (Operators, Console sign-in), admin-console.ts (Caller, alpha/beta), legacy-schema.ts, raw-ws.ts, frame-arbitraries.ts, ws-client.ts, rest-channels.ts, tcp-proxy.ts, webhook-fixture.ts, webhook-receiver.ts, fake-firebase.ts, effect-logs.ts, test-connection.ts, metrics.ts, uploads.ts (presign, real PUT, file message), object-store.ts (the test bucket read and written directly), upload-reservations.ts (reservations through the gateway's services, aged by SQL)
│   │
│   ├── react-native/                   # @kithwire/chat-react-native — consumed via Metro
│   │   └── src/
│   │       ├── index.ts                # Full public API (core collection re-exported)
│   │       ├── cache/                  # MMKVCacheAdapter (requires MMKV), MessageCache (bounded, validated, onCorrupt)
│   │       ├── fragment/               # createChatFragment() factory
│   │       ├── client/                 # createKithwireClient (React Native's WebSocket)
│   │       ├── providers/              # KithwireChatProvider (provider stack), ChatProvider (one connection per client/user, connectionError, display names), ThemeProvider, …
│   │       ├── hooks/                  # useKithwireChat, useMessages, useStreams, useChannel, useConnectionState, useTypingIndicator, useReadReceipts, useMessageSearch, usePresence, useUpload
│   │       ├── modules/                # Header, Input, MessageList modules
│   │       ├── components/             # Message bubbles, attachments (useAttachmentTile), cards, AgentBadge, indicators, separators
│   │       ├── contexts/, theme/, localization/
│   │       └── platform/               # Native file/media/clipboard/notification services (typed results, NativeModuleUnavailableError)
│   │
│   ├── react/                          # @kithwire/chat-react — ESM+CJS+DTS via tsup
│   │   └── src/
│   │       ├── index.ts                # Full public API (client/transport re-exported from core); utils.ts is the server-safe entry
│   │       ├── cache/                  # LocalStorageCacheAdapter (onError), MemoryCacheAdapter re-export
│   │       ├── providers/              # KithwireChatProvider
│   │       ├── hooks/                  # useKithwireChat, useMessages, useStreams, useChannel, useConnectionState, useTypingIndicator, useReadReceipts, useMessageSearch, usePresence, useUpload
│   │       ├── components/             # ChatUI (MessageTimeline, MessageRow, MessageErrorBoundary), MessageContent, MessageInput, cards, AgentBadge, Modal, ContextMenu, FileViewer
│   │       └── styles/, theme/, localization/
│   │
│   ├── console/                        # @kithwire/console — static Next.js 15 export (basePath /console) served by the gateway
│   │   ├── out/                        # Built export (ignored); CONSOLE_DIR's default
│   │   └── src/
│   │       ├── app/                    # (auth) sign-in, set-password; (console) applications, application, api-keys, users, channels, conversation, audit, operators
│   │       ├── api/                    # admin-client.ts (typed /admin/v1 client, credentials: include), request.ts, errors.ts, types.ts, query.ts
│   │       ├── auth/auth-client.ts     # better-auth/react client for /api/auth
│   │       ├── features/               # One folder per screen (api-keys, application, applications, audit, auth, channels, conversation, operators, users)
│   │       ├── components/             # shell/ (sidebar, application switcher), ui/ (shadcn/ui), shared states and dialogs
│   │       ├── permissions.ts          # What the signed-in Operator may see and do
│   │       └── __tests__/              # Vitest + Testing Library
│   │
│   ├── server/                         # @kithwire/server — typed Admin API client for product backends, and @kithwire/server/webhooks (no dependencies; ESM+CJS+DTS via tsup, one entry per export path)
│   │   ├── scripts/generate.mjs        # openapi-typescript over gateway/openapi.json (API-key operations only) → src/generated/admin-api.ts; --check fails on drift
│   │   ├── scripts/check-docs.mjs      # Typechecks the ```ts examples of README.md, docs/server-sdk.md and docs/getting-started.md against src (docs-prelude.d.ts); part of `typecheck`
│   │   ├── src/
│   │   │   ├── kithwire-server.ts         # createKithwireServer → KithwireServer (resource groups; reads no environment)
│   │   │   ├── resources/              # application.ts, users.ts (users, users.sessions, sessions), channels.ts (channels, channels.participants, channels.admins), content.ts (channels.messages, audit events), api-keys.ts, webhooks.ts (webhooks, webhooks.deliveries), push.ts
│   │   │   ├── webhooks.ts, constant-time.ts # @kithwire/server/webhooks: verifyWebhookSignature (Web Crypto only, edge-clean) and the header names
│   │   │   ├── http.ts                 # One call: path from ROUTES, X-Request-Id, RequestOptions (signal, timeoutMs for the whole call, attemptTimeoutMs, requestId), retries, decode
│   │   │   ├── wire.ts, checks.ts      # The one boundary: snake_case wire ↔ camelCase types, validated (never cast)
│   │   │   ├── timestamps.ts           # The one normalizer of timestamp inputs (Date | ISO string | epoch ms) and the ISO string every output is
│   │   │   ├── operations.ts           # Wire types per operationId; IDEMPOTENT (what may be retried)
│   │   │   ├── errors.ts               # KithwireError classes with one `code`; isKithwireError / isKithwireApiError by a Symbol.for brand (dual-package safe)
│   │   │   ├── retry.ts, api-error.ts, pagination.ts, types.ts
│   │   │   ├── generated/admin-api.ts  # Generated, committed; excluded from Biome
│   │   │   └── __tests__/              # Unit tests over an injected fetch and manual clock; types.test.ts holds the compile-time contracts
│   │   └── test/                       # integration/admin-api.test.ts: every method against the real gateway in a private database (helpers/private-gateway.ts); dual-package.test.ts builds ESM and CJS and checks the guards across both copies in one process (fixtures/dual-package.mjs); webhooks-edge.test.ts runs the built @kithwire/server/webhooks in a context with only Web Crypto and TextEncoder
│   ├── ios/                            # Swift package sources: KithwireChat (core), KithwireChatUI (UIKit), tests
│   └── android/                        # Gradle: chat-core, chat-ui, chat-ui-compose, sample
│
├── examples/
│   ├── scripts/                        # @kithwire/example-scripts — dev-seed (users, Agent agent-eve, channels; seed-output.json + seed-public.json), example-api-key.ts (creates or rolls the `examples` key), kithwire.ts (the `@kithwire/server` client with that key), token-backend (local session backend), stream-demo; `seed` and `token-backend` build `@kithwire/server` first
│   ├── shared/                         # @kithwire/example-shared — parsePublicSeed, demo identities and commands, fetchDemoSession, MemoryStorage; ./node reads the seed file (source-only)
│   ├── web/                            # @kithwire/example-web — Next.js 15 sample; providers and shell in the app/(chat) route group
│   ├── react-native/                   # @kithwire/example-react-native — bare RN sample (screens/chat/*)
│   ├── eve-channel/                    # @kithwire/example-eve-channel — Eve defineChannel adapter (source-only, no build)
│   │   └── src/                        # adapter.ts (KithwireEveAdapter), kithwire-to-eve.ts, turn-state.ts, agent-input-card.ts, channel.ts + inbound.ts (loopback routes), frame-scheduler.ts, message-sender.ts (retries rate-limited Messages), budgets.ts, text-cuts.ts, types.ts, harness.ts, __fixtures__/eve-consumer.ts (compile-only)
│   ├── load/                           # @kithwire/load — provision/, driver/ (worker threads, VirtualUser), run/, scenarios/ (S1–S9), accounting/ (ledger), metrics/, report/, cli/
│   ├── ios/, android/                  # Native sample guides
│   └── seed-output.json, seed-public.json, backend-api-key.json # Written by pnpm seed (ignored; backend-api-key.json is 0600)
│
├── scripts/                            # dev-credentials.mjs (with dev-environment.mjs: creates or completes .env), gateway-auth.mjs (loads the gateway's decoders), CI scripts (ci-*.mjs/sh); gateway-image-pin.mjs (Dockerfile Node pin from .nvmrc), rustfs-admin.mjs (the bucket-scoped RustFS user of the gateway), test/compose-exposure.mjs (what each Compose file publishes and requires), RustFS setup, native/ (conformance.ts, fuzz-corpus.ts, prepare-samples.mjs, fixture seeding), design/, test/
├── docs/                               # Integration guides, contributing/ (architecture, conventions, testing, concerns, stack, structure, integrations), operations.md (self-hosting), protocol.md, site/ (static docs site)
├── .github/workflows/                  # ci.yml, pages.yml (docs deploy), native.yml, release.yml
├── docker-compose.yml                  # Development infrastructure only: Postgres 16 + RustFS + bucket init, loopback
├── deploy/                             # Deployable stack: docker-compose.yml (no default secret), .env.example
├── package.json                        # Root pnpm scripts
├── pnpm-workspace.yaml                 # Workspace config and the Effect version catalog
├── turbo.json                          # Build pipeline; FUZZ_* in globalEnv
├── tsconfig.base.json                  # Shared TS config
└── .env.example                        # Environment variable docs
```

## Entry Points

- **Gateway service entry:** `packages/gateway/src/index.ts` loads `.env` and the config, then starts `gatewayProgram` (`src/gateway-program.ts`) under `NodeRuntime.runMain`. Tests build the same program through `startGateway` in `src/gateway.ts`.
- **REST entry:** `packages/gateway/src/rest/server/rest-routes.ts` mounts the `HttpApi` handlers (client and `/admin/v1`), `/api/auth`, `/console`, CORS, error responses, and the HTTP fallback for `/ws`.
- **WS upgrade entry:** `packages/gateway/src/ws/upgrade-handler.ts` takes `/ws` upgrades directly from Node and runs them on `SocketRuntime`.
- **Connection entry:** `packages/gateway/src/ws/connection-setup.ts` runs a setup inside its deadline. `connection-registration.ts` then transfers ownership to `ConnectionRecord`.
- **Frame entry:** `packages/gateway/src/ws/frame-receiver.ts` runs `handle(connection, ordered, raw)`.
- **React Native SDK entry:** `packages/react-native/src/index.ts`. Metro consumes it as source.
- **React Web SDK entry:** `packages/react/src/index.ts`. tsup builds it to ESM, CJS, and DTS.
- **Console entry:** `packages/console/src/app/layout.tsx`. `pnpm console:build` builds the static export, and `pnpm console:dev` serves it on `:3200`.
- **Core library entries:** `packages/core/src/index.ts`, `src/testing/index.ts` (`@kithwire/chat-core/testing`), and `src/testing/arbitraries.ts` (`@kithwire/chat-core/testing/arbitraries`). tsup builds all three.

## Module Boundaries and Dependency Direction

```
@kithwire/chat-core
    ^           ^           ^
@kithwire/gateway  @kithwire/chat-react-native  @kithwire/chat-react
                                                ^
                     @kithwire/console (also imports @kithwire/chat-core)

@kithwire/server (standalone; zero runtime dependencies)
```

- `@kithwire/chat-core` has zero runtime dependencies on the other packages.
- Neither client SDK depends on `@kithwire/gateway` or on the other SDK.
- `@kithwire/console` depends on core and `@kithwire/chat-react`. It reaches the gateway over HTTP only.
- `@kithwire/server` has no runtime dependencies. Its integration suite imports the gateway's test helpers through a dev dependency on `@kithwire/gateway`. `@kithwire/example-scripts` depends on it.
- `turbo.json` sets the build order: `core` builds first (`^build` dependency).
- Some imports cross packages by relative path, and Turbo does not track them. If you change one of these inputs, verify with `--force`:
  - Root scripts and `examples/load` import a few pure gateway modules (session signing, decoders).
  - The gateway's `test/identity-isolation.test.ts` imports `examples/scripts/src/demo-channels.ts` and `packages/server/src`.

## Configuration File Locations

| File | Purpose |
|---|---|
| `packages/gateway/src/config.ts` | Runtime config, read from the environment through Effect `Config` |
| `pnpm-workspace.yaml` | Workspace members, and the `catalog:` of exact Effect versions |
| `.env.example` | Reference for all environment variables |
| `tsconfig.base.json` | Root TypeScript config |
| `packages/*/tsconfig.json`, `tsconfig.test.json` | TypeScript config per package, which extends the base, and the config that typechecks its tests |
| `packages/*/tsup.config.ts` | Build config per package |
| `packages/console/next.config.ts`, `.env.development` | Static export under `/console`, and `NEXT_PUBLIC_KITHWIRE_API_ORIGIN` for `pnpm console:dev` |
| `packages/gateway/vitest.config.ts` | Parallel `unit` project and serial `integration` project. Excludes `*.nightly.fuzz.test.ts` unless `FUZZ_NIGHTLY` is set |
| `.npmrc` | Sets `node-linker=hoisted` |
| `turbo.json` | Task pipeline |
| `biome.json` | Lint and format rules. Excludes generated JSON |
| `docker-compose.yml` | Local dev services, on loopback only |
| `deploy/docker-compose.yml`, `deploy/.env.example` | Deployable stack and its mandatory settings (`docs/operations.md`) |

## Native SDKs

- `Package.swift`: Products and targets of the Swift package.
- `packages/ios/Sources/KithwireChat`: The Swift core.
  - Transport (`WebSocketTransport.swift`) and REST client (`Networking.swift`).
  - Frame decoding against the schemas (`ServerFrames.swift`, `JSONSchema.swift`, `JSONParser.swift`).
  - Models, pending acks, queue and cache (`CacheWriter.swift`), session rules, reducer, and generated resources.
- `packages/ios/Sources/KithwireChatUI`: UIKit modules and controller, cards, themes, and a SwiftUI wrapper.
- `packages/android/{chat-core,chat-ui,chat-ui-compose,sample}`: Gradle modules for the core, the Views, the Compose wrapper, and the sample app.
- `packages/core/conformance`: Generated shared vectors and the fuzz corpus. The native resource folders hold the same files, plus the frame schemas and policy.
- `scripts/native`: Generators for conformance files and the fuzz corpus, and the script that prepares local samples.
- `examples/ios`: A runnable Xcode app. `examples/android`: The entry guide for the Gradle sample.
