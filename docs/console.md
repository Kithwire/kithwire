# Admin Console

The Console is a static web application that the gateway serves at `/console`. Operators use it to manage Applications, API keys, Users, Channels, conversations, webhooks, other Operators, and audit logs. Every action in the Console calls the public Admin API (`/admin/v1`, [`packages/gateway/openapi.json`](../packages/gateway/openapi.json)), so you can also script every workflow.

**Three isolated identities:** Kithwire has three types of principal, and each one has its own credential.

- **Operators** manage a deployment. They sign in and hold a Console session cookie.
- **API keys** authenticate backends with a `kithwire_sk_…` token.
- **Users** connect through the client SDKs with a session JWT.

A credential of one type never works in the place of another.

## First run

1. Set `CONSOLE_AUTH_SECRET` to the output of `openssl rand -hex 32`, and set `KITHWIRE_OWNER_EMAIL`.
2. Start the gateway. If the deployment has no owner, the gateway creates an owner account for that email address, without a password. It logs a reminder, never a link.
3. Create a set-password link. The link works one time and expires after 24 hours.
   - Checkout: `pnpm operator:reset-password you@example.com`
   - Container: `docker compose -f deploy/docker-compose.yml exec gateway kithwire operator:reset-password you@example.com`
4. Open the link (`…/console/set-password/#token=…`), set a password, and sign in at `/console`.
5. Create an Application in the Console, or run `pnpm app:create <id> <name>`.
6. Issue a scoped API key for your backend.

> **No built-in email:** Kithwire does not send email. It shows each set-password link once to the person who creates it (for first sign-in, an invitation, or a reset). Send the link through a channel you trust. Creating a new link voids that Operator's earlier links, and setting a new password ends all their active sessions.
>
> The token travels only in the URL fragment (`#token=…`), so it never reaches an access log or a `Referer` header. The page clears the fragment before it submits the form.

### Commands in the gateway image

The gateway image includes every CLI task as `kithwire <command>`. Each command reads its settings from the container environment (`DATABASE_URL`, `CONSOLE_PUBLIC_URL`, `PORT`):

| Checkout | Gateway image |
|---|---|
| `pnpm db:migrate` | `kithwire db:migrate` |
| `pnpm db:gateway-role` (needs `GATEWAY_DATABASE_URL`) | `kithwire db:gateway-role` |
| `pnpm app:create <id> <name>` | `kithwire app:create <id> <name>` |
| `pnpm apikey:create <app> <name> --grants a,b,c [--expires-at <ISO>] [--roll]` | `kithwire apikey:create …` |
| `pnpm operator:reset-password <email>` | `kithwire operator:reset-password <email>` |
| `pnpm webhooks:secrets [--reseal]` | `kithwire webhooks:secrets [--reseal]` |

In the deployed stack, run `docker compose -f deploy/docker-compose.yml exec gateway kithwire <command>`. For a standalone container, run `docker run --rm --log-driver none -e DATABASE_URL=… <image> kithwire <command>`. Always run `db:migrate` and `db:gateway-role` as the Postgres role that owns the schema (see [Self-hosting](operations.md#settings)).

## Operators and roles

The Deployment owner invites Operators by email and gives each one a role per Application. The owner can also change roles, reset passwords, and disable accounts. When the owner disables an account, its Console sessions and unused links stop immediately. You cannot disable the last active owner.

| Role | Permissions |
|---|---|
| `viewer` | Read Application settings, policy, Users, sessions, Channels, and members |
| `moderator` | All `viewer` permissions. Edit or disable Users, revoke sessions, create or update Channels, manage members and Channel admins, and delete Messages |
| `manager` | All `moderator` permissions. Set User rate-limit multipliers, edit the Application and its policy, manage API keys and webhooks, and read the audit log |
| `content_read` (flag) | Read Message history and presigned attachment URLs (**Content read**) |
| Deployment owner | Full access to all Applications (including `sessions.issue`). Create Applications, manage Operators, and read the deployment audit log |

> Only the Deployment owner and API keys with the `sessions.issue` grant can issue User sessions. The Console hides actions that you cannot use, but the gateway makes the authorization decision on every request.

## Content reads and audit

A **Content read** is any request through `/admin/v1` for Message history or for an attachment URL. The rule is the same for Operators and API keys. Content reads **fail closed**: the gateway writes a `messages.read` (`allow`) audit row before it returns content. If that write fails, the gateway returns `500` and no content.

- **Deduplication:** The gateway writes one row per actor, target, and Application in each 10-minute window, measured by the database clock. The target is a Channel, or a Channel and an attachment.
- **In the Console:** Each conversation page shows a permanent banner: *"Your access to this conversation is logged"*. Message history does not contain attachment URLs. When you open a file, the gateway creates a presigned URL that is valid for 5 minutes.
- **Changes and refusals:** For Admin API changes and refusals, the gateway records the actor, target, and outcome. These rows are best-effort, so a failed write does not stop the request.
- **Deployment events:** The **Deployment audit log** (`/console/deployment-audit/`) shows Application creation, Operator management, and cross-Application probes. Only the owner can read it.
- **Retention:** Audit rows do not expire. If you need a retention limit, delete old rows from `audit_events` with SQL.

## API keys

A backend authenticates to `/admin/v1` with `Authorization: Bearer kithwire_sk_…`. Each key belongs to one Application. Kithwire stores only the SHA-256 hash and a 15-character prefix, and shows the full secret once, when you create or roll the key.

- **Create:** Use the Console or `pnpm apikey:create`.
- **Roll:** A roll replaces the secret and keeps the key. The old secret stops immediately on every gateway.
- **Revoke:** The key stops immediately. Unknown, revoked, and expired keys all return `401`.
- **No privilege escalation:** You cannot create, edit, roll, or revoke a key with grants that you do not hold. For example, you must hold `sessions.issue` or `messages.read` to manage a key that has it.

<details>
<summary>API key grants reference</summary>

| Grant | Allows |
|---|---|
| `application.read` / `application.write` | Read settings and policy. Update the name and session lifetimes |
| `policy.write` | Replace the Application policy |
| `api_keys.manage` | List, create, update, roll, and revoke API keys |
| `webhooks.manage` | Manage webhook endpoints, secrets, and redeliveries (`include_content` also needs `messages.read`) |
| `push.manage` | Manage the Firebase credentials for push, and send test notifications (`include_content` also needs `messages.read`) |
| `users.read` / `users.write` | List and view Users and sessions. Create, update, and disable Users |
| `users.rate_limits` | Set the `rate_limit_multiplier` of a User (also needs `users.write`) |
| `sessions.issue` / `sessions.revoke` | Issue User session tokens. Revoke one or all sessions |
| `channels.read` / `channels.write` | List and view Channels. Create and update Channels |
| `members.write` / `admins.assign` | Add and remove members. Assign and remove Channel admins |
| `messages.read` / `messages.delete` | Read content, with an audit row. Delete any Message |
| `audit.read` | Read the Application audit log |

A typical product backend needs `users.write`, `sessions.issue`, `sessions.revoke`, `channels.write`, `members.write`, and `admins.assign`.

</details>

## Webhooks in the Console

Managers find webhooks under Application → **Webhooks** (`webhooks.manage`). There they create endpoints, turn delivery on or off, inspect deliveries (`Pending`, `Delivered`, `Failed`), and send a delivery again. The Console shows each signing secret once.

To turn on **Include Message content**, you also need `content_read`. The gateway audits every change. For signature verification and the SSRF rules for destinations, see [Webhooks](webhooks.md).

## Push notifications in the Console

Managers find push under Application → **Push notifications** (`push.manage`). There they save the Firebase service account of the Application, turn push on or off, see the last error, and send a test notification to a User. The Console never shows the private key again.

To show Message text and names in notifications, you also need `content_read`. The gateway audits every change. For the full setup, see [Push notifications](push-notifications.md).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `CONSOLE_ENABLED` | `true` | Set to `false` (`0`/`no`/`off`) to disable `/console`, `/api/auth`, and Operator sessions. API keys can still use the Admin API. |
| `CONSOLE_AUTH_SECRET` | — | Necessary when the Console is enabled. Use ≥32 bytes, ≥8 different characters, and no value from this repository. A new secret signs all Operators out. |
| `KITHWIRE_OWNER_EMAIL` | — | Creates the first Deployment owner when none exists. |
| `CONSOLE_PUBLIC_URL` | — | Public `http(s)` origin for Better Auth, set-password links, and CSRF origin checks. |
| `CONSOLE_TRUSTED_ORIGINS` | — | More origins that can send credentials, separated by commas. In development, `http://localhost:3200` is also trusted. |
| `CONSOLE_TRUSTED_PROXIES` | — | Proxy IPs or CIDRs, separated by commas. The gateway trusts `X-Forwarded-For` and `X-Forwarded-Proto` only from these addresses. |
| `CONSOLE_DIR` | `packages/console/out` (`/console/out` in image) | Path to the static Console build. |

## Running behind a proxy

Serve `/console`, `/admin/v1`, and `/api/auth` on the same public origin as the gateway. Set `CONSOLE_PUBLIC_URL` to that origin, and forward the original `Host` header.

- **CSRF and origin checks:** An Admin API request with a cookie must have a matching `Origin` header. `Sec-Fetch-Site: same-origin` and `x-kithwire-console` are the fallbacks. All other cookie requests receive `403`. Requests with an API key do not need these headers.
- **Sign-in rate limits:** Each gateway process counts requests per client IP address (per `/64` for IPv6). The limit is `3 / 10 s` for a sign-in or password change, and `3 / 60 s` for a password reset.
- **Client address:** Behind a reverse proxy, always set `CONSOLE_TRUSTED_PROXIES`. Otherwise, all Operators share the proxy's rate limit.
- **CSP and caching:** Console pages carry a CSP with pinned hashes, which the gateway computes at startup. After `pnpm console:build`, restart the gateway. Browsers cache the assets under `/console/_next/static/` for 1 year. HTML pages use `no-cache`.

<details>
<summary>Auth sessions, Better Auth variables, and local Console development</summary>

- **Sessions:** A Console session lasts 7 days. A call to `/api/auth/get-session` extends it, but an Admin API call does not. Better Auth uses its own Postgres pool of 2 connections.
- **Better Auth variables:** Do not set `BETTER_AUTH_SECRETS`, `BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, or `BETTER_AUTH_TELEMETRY`. Use the `CONSOLE_*` variables to configure Kithwire.
- **Local development:** `pnpm console:dev` starts the Next.js development server on `:3200` against the gateway on `:3100`. `pnpm console:build` writes the static export.

</details>
