# @kithwire/server

This package is the Kithwire Admin API client for your backend. Use it to create Users, issue session tokens, manage Channels and their Participants, moderate Messages, read the audit log, and manage API keys. It has one typed method per operation and no dependencies. It runs wherever `fetch` does: Node 20+, Bun, Deno, Cloudflare Workers, and Vercel Edge.

The client holds an API key (`kithwire_sk_…`), so run it only on a server. Browsers and mobile apps use the client SDKs (`@kithwire/chat-react`, `@kithwire/chat-react-native`, and the native SDKs) with a session token that your backend issues.

```bash
npm install @kithwire/server
```

## Issue a session for your signed-in user

Your backend already knows who is signed in. When that user opens chat, create or update the User in Kithwire, issue a session, and return its token:

```ts
// chat-session.ts (server only)
import { createKithwireServer, isKithwireApiError } from "@kithwire/server";

const kithwire = createKithwireServer({
  baseUrl: process.env.KITHWIRE_GATEWAY_URL!, // the gateway's origin, e.g. https://chat.example.com
  apiKey: process.env.KITHWIRE_API_KEY!, // needs users.write and sessions.issue
  applicationId: "acme",
});

// A Web-standard handler: Next.js route handlers, Hono, Workers and Bun take it as is.
export async function POST(request: Request): Promise<Response> {
  const user = await currentUser(request); // your own authentication
  if (!user) return new Response(null, { status: 401 });

  try {
    await kithwire.users.upsert(user.id, {
      nickname: user.displayName,
      profileUrl: user.avatarUrl,
    });
    const session = await kithwire.users.sessions.issue(user.id);
    return Response.json({ token: session.token, expiresAt: session.expiresAt });
  } catch (error) {
    if (isKithwireApiError(error)) {
      console.error("Kithwire refused", error.code, error.message, error.requestId);
      return new Response(null, { status: 502 });
    }
    throw error;
  }
}
```

`createKithwireServer` reads no environment variables, so pass every setting yourself. The examples in this repository keep the gateway origin in `KITHWIRE_GATEWAY_URL` and the key in `KITHWIRE_API_KEY`.

The client SDK asks for one token per user and keeps it for all requests and reconnects. It asks again when another user connects, or once when the gateway refuses the token. Give the SDK a function that calls your backend route:

```tsx
// chat-client.ts (browser)
import { createKithwireClient } from "@kithwire/chat-react";

const getSessionToken = async (): Promise<string> => {
  const response = await fetch("/api/chat-session", { method: "POST" });
  if (!response.ok) throw new Error(`No chat session: ${response.status}`);
  const { token } = await response.json();
  return token;
};

export const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: getSessionToken,
});
// <KithwireChatProvider client={client} userId={user.id}> … </KithwireChatProvider>
```

The user now needs a Channel to open. Your backend creates the Channel, stores its id, and passes that id to the chat screen of each Participant:

```ts
const channel = await kithwire.channels.create({
  type: "support",
  metadata: { ticket: "T-1042" },
  participants: [
    { userId: "customer-17", role: "customer" },
    { userId: "agent-4", role: "agent" },
  ],
});
await db.tickets.update("T-1042", { channelId: channel.id });
```

Create the API key in the Console, or run `pnpm apikey:create <app> <name> --grants users.write,sessions.issue,channels.write,members.write`. Give each key only the grants that its backend uses.

## Client

```ts
import { createKithwireServer } from "@kithwire/server";

const kithwire = createKithwireServer({
  baseUrl: "https://chat.example.com", // gateway origin; a trailing slash is ignored
  apiKey: process.env.KITHWIRE_API_KEY!,
  applicationId: "acme",
  // Optional, with their defaults:
  fetch: (url, init) => fetch(url, init), // the platform's fetch
  timeoutMs: 30_000, // one call in all: every attempt and every wait
  attemptTimeoutMs: 10_000, // one attempt
  retry: { maxRetries: 2, baseDelayMs: 250, maxDelayMs: 5000 },
});
```

A client works with one Application: the one that owns its API key. The TypeScript API uses camelCase, and the package converts names to and from the snake_case of the wire.

The methods are in groups, one per resource. If a resource belongs to a User or a Channel, its group is nested under that parent, and each method takes the parent id first.

| Group | Methods | Grant |
|---|---|---|
| `kithwire.application` | `get()`, `update(changes)` | `application.read`, `application.write` |
| `kithwire.policy` | `get()`, `replace(policy)` | `application.read`, `policy.write` |
| `kithwire.users` | `upsert(userId, profile?)`, `get(userId)`, `list(params?)`, `listAll(params?)`, `setStatus(userId, status)` | `users.write`, `users.read`; `users.rate_limits` too to set `rateLimitMultiplier` |
| `kithwire.users.sessions` | `issue(userId, session?)`, `list(userId, params?)`, `listAll(userId, params?)`, `revokeAll(userId)` | `sessions.issue`, `users.read`, `sessions.revoke` |
| `kithwire.sessions` | `revoke(sessionId)` | `sessions.revoke` |
| `kithwire.channels` | `create(channel)`, `get(channelId)`, `list(params?)`, `listAll(params?)`, `update(channelId, changes)` | `channels.write`, `channels.read` |
| `kithwire.channels.participants` | `add(channelId, participant)`, `list(channelId, params?)`, `listAll(channelId, params?)`, `remove(channelId, userId)` | `members.write`, `channels.read` |
| `kithwire.channels.admins` | `assign(channelId, userId)`, `remove(channelId, userId)` | `admins.assign` |
| `kithwire.channels.messages` | `list(channelId, params?)`, `listAll(channelId, params?)`, `delete(channelId, messageId)`, `attachmentUrl(channelId, attachmentId)` | `messages.read`, `messages.delete` |
| `kithwire.auditEvents` | `list(params?)`, `listAll(params?)` | `audit.read` |
| `kithwire.apiKeys` | `list(params?)`, `listAll(params?)`, `create(key)`, `update(keyId, changes)`, `roll(keyId)`, `revoke(keyId)` | `api_keys.manage` |
| `kithwire.webhooks` | `list()`, `get(webhookId)`, `create(webhook)`, `update(webhookId, changes)`, `rollSecret(webhookId)`, `remove(webhookId)` | `webhooks.manage` (`includeContent: true` also needs `messages.read`) |
| `kithwire.webhooks.deliveries` | `list(webhookId, params?)`, `listAll(webhookId, params?)`, `redeliver(webhookId, deliveryId)` | `webhooks.manage` |
| `kithwire.push` | `get()`, `save(changes)`, `remove()`, `test(userId)` | `push.manage` (`includeContent: true` also needs `messages.read`) |

Every method accepts [request options](#request-options) as its last argument, and its doc comment names the grant that it needs. To read Messages or an attachment URL is a Content read. The gateway records each Content read in the audit log.

Some methods have special inputs or results:

- `channels.create` and `channels.update` return a `ChannelWithParticipants`: the `Channel` plus its `participants`.
- `channels.update`, `application.update`, `apiKeys.update`, `webhooks.update`, and `push.save` need at least one field. The types reject an empty object.
- `webhooks.list()` returns an array, not a page. It holds every endpoint of the Application, at most 20, so no active endpoint is out of view.

### Timestamps

The package returns every timestamp as an ISO 8601 string (`"2027-01-01T00:00:00.000Z"`). For input, such as `expiresAt` on a session or key, it accepts three forms:

- A `Date`.
- An ISO 8601 date-time with a time zone.
- Milliseconds since the epoch.

Any other value throws a `TypeError` before the SDK sends a request. Examples are a date without a time and a time without a zone.

```ts
await kithwire.users.sessions.issue(userId, { ttlSeconds: 15 * 60 });
await kithwire.users.sessions.issue(userId, { expiresAt: "2027-01-01T00:00:00Z" });
await kithwire.users.sessions.issue(userId, { expiresAt: new Date(Date.now() + 900_000) });
```

For a session, pass `ttlSeconds` or `expiresAt`. Both the types and the call refuse the two together. If you pass neither, the gateway uses the Application's `sessionTtlSeconds`. A lifetime above `sessionMaxTtlSeconds` returns 400.

The gateway accepts only a point in time, so the SDK calculates `ttlSeconds` from the clock of your server. If that clock is fast, a lifetime at the maximum can go over the limit.

### What is not here

Eight operations of the Admin API apply to the whole deployment. Only a signed-in Operator can call them, and an API key gets 403. This package omits them, so use the Console for these tasks:

- Read the current Operator (`GET /admin/v1/me`).
- List and create Applications.
- List, invite, update, and reset Operators.
- Read the deployment audit log (`/admin/v1/audit-events`).

To send a Message as a User, issue a session for that User and use a client SDK.

The gateway does not support these operations yet:

- Send a Message from a backend, such as a system notice.
- List the Channels of one User.
- Use an idempotency key on a create call.
- Upsert records in bulk.

## Verifying a webhook

`@kithwire/server/webhooks` proves that a request came from Kithwire ([docs/webhooks.md](../../docs/webhooks.md)). It has no dependencies, uses only Web Crypto and `TextEncoder`, and does not load the Admin API client. Thus, it runs on Node 20+, Bun, Deno, and edge runtimes.

```ts
import {
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@kithwire/server/webhooks";

export async function POST(request: Request): Promise<Response> {
  const body = await request.text(); // the bytes as they arrived, before any parsing
  const signed = await verifyWebhookSignature({
    secret: process.env.KITHWIRE_WEBHOOK_SECRET!,
    header: request.headers.get(WEBHOOK_SIGNATURE_HEADER),
    body,
  });
  if (!signed) return new Response(null, { status: 401 });
  const event: { id: string; type: string } = JSON.parse(body);
  console.log(event.type, event.id); // deduplicate on event.id: delivery is at least once
  return new Response(null, { status: 204 });
}
```

`verifyWebhookSignature` resolves `true` when both of these conditions are true:

- `X-Kithwire-Signature` is `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>` for this body and secret. The comparison takes constant time.
- `t` is within `toleranceSeconds` (default 300) of `now`. The default for `now` is the system clock. You can pass a `Date`, an ISO 8601 string, or epoch milliseconds.

A missing or malformed header resolves `false`. An invalid `now` or `toleranceSeconds` throws a `TypeError`. The `body` can also be a `Uint8Array`.

A header can carry up to `WEBHOOK_SIGNATURES_MAX` (4) `v1` signatures, and one match is sufficient. Kithwire sends one signature. When you roll a secret, Kithwire changes to the new one immediately. To refuse no deliveries, check both the new and the old secret for a few minutes after the roll.

The package exports the header names as `WEBHOOK_SIGNATURE_HEADER`, `WEBHOOK_EVENT_ID_HEADER`, `WEBHOOK_EVENT_TYPE_HEADER`, and `WEBHOOK_ATTEMPT_HEADER`.

## Request options

The last argument of every method holds the settings for that one call:

```ts
const controller = new AbortController();

await kithwire.users.get(userId, {
  signal: controller.signal, // abandon the call
  timeoutMs: 2000, // this call in all, instead of the client's timeoutMs
  attemptTimeoutMs: 500, // each attempt, instead of the client's
  requestId: "req-7f3a", // your own X-Request-Id, 1 to 128 visible ASCII characters
});
```

**How long a call can take.** One call can send more than one request, because the SDK retries. Two limits apply:

- `timeoutMs` limits the whole call: every request and every wait between requests. The default is 30 seconds.
- `attemptTimeoutMs` limits one request. The default is 10 seconds, so a call that is [sent once](#retries) ends within 10 seconds.

`timeoutMs` covers the whole call because a request handler usually has its own deadline. A limit that grew with each retry would hide the real duration. To give a call the deadline of your handler, pass `timeoutMs` or a signal:

```ts
// The time this handler has left, however it is spent.
await kithwire.users.upsert(userId, {}, { signal: AbortSignal.timeout(1500) });
```

When a limit expires, the call rejects with `KithwireTimeoutError`, and its `timeoutMs` is the limit that expired. The SDK retries a request that timed out if it is safe to repeat and the call has time left. If the next wait would pass the deadline of the call, the SDK does not start it. The call rejects at once with the last error, which tells you more than a timeout does.

**Abort.** When `signal` aborts, the SDK cancels the active request and ends any wait. The call rejects at once with `KithwireAbortError` (`code: "aborted"`). Its `reason` is `signal.reason`: your `abort()` value, or the `TimeoutError` from `AbortSignal.timeout()`. You can thus tell your own deadline from a limit of the SDK. In both cases, the gateway possibly received the request.

**`listAll`.** Each page is one call with its own `timeoutMs`. The `signal` stops the iteration, and the SDK sends `requestId` with every page.

## Pagination

`list` returns one page and the cursor of the next page. `listAll` is an async iterator that fetches each page when your loop reaches it:

```ts
const page = await kithwire.users.list({ status: "active", limit: 100 });
page.items; // User[]
page.nextCursor; // string, or null on the last page

for await (const user of kithwire.users.listAll({ status: "active" })) {
  // every active User; stop early with break and no further page is fetched
}
```

Message history uses Message ids instead of a cursor, and you can read it in two directions. Each page keeps the order of the read:

| `channels.messages.list(channelId, params)` | Order of `items` |
|---|---|
| `{}` | Newest first, from the newest Message back |
| `{ before: id }` | Newest first, from the Message before `id` back |
| `{ after: id }` | Oldest first, from the Message after `id` forward |

The result is `{ items, hasMore }`. To continue, pass the id of the last item as the same `before` or `after`. The types and the call refuse `before` together with `after`. `channels.messages.listAll(channelId, params)` accepts `before`, `after`, and `limit`, and yields every Message in the same order.

```ts
const newest = await kithwire.channels.messages.list(channelId, { limit: 20 });
const older = await kithwire.channels.messages.list(channelId, {
  before: newest.items.at(-1)?.id,
  limit: 20,
});

for await (const message of kithwire.channels.messages.listAll(channelId, { after: 1042 })) {
  // everything sent since Message 1042, oldest first
}
```

## Errors

Every failed call rejects with a `KithwireError` that has `code`, `method`, `path`, and `requestId`. The SDK sends the `requestId` as `X-Request-Id`, and the gateway writes it to its logs and audit events. One id thus finds the request on both sides.

| `code` | Class | When |
|---|---|---|
| `bad_request` | `KithwireBadRequestError` | HTTP 400 |
| `channel_full` | `KithwireChannelFullError` | HTTP 400 from a full Channel. Adds `maxMembers`. Extends `KithwireBadRequestError`. |
| `unauthorized` | `KithwireUnauthorizedError` | HTTP 401. The key is unknown, revoked, or expired. |
| `forbidden` | `KithwireForbiddenError` | HTTP 403. The key lacks the grant or belongs to another Application, or the User is disabled. |
| `not_found` | `KithwireNotFoundError` | HTTP 404 |
| `conflict` | `KithwireConflictError` | HTTP 409 |
| `rate_limited` | `KithwireRateLimitedError` | HTTP 429 |
| `service_unavailable` | `KithwireApiError` | HTTP 503 |
| `server_error` | `KithwireApiError` | Any other 5xx status |
| `unexpected_status` | `KithwireApiError` | Any other status |
| `timeout` | `KithwireTimeoutError` | No response within `timeoutMs` or `attemptTimeoutMs`. Adds `timeoutMs`, the limit that expired. |
| `network` | `KithwireNetworkError` | No response at all. `cause` is the error that `fetch` threw. |
| `invalid_response` | `KithwireResponseError` | A 2xx response whose body does not match the contract. |
| `aborted` | `KithwireAbortError` | Your `signal` aborted. Adds `reason`. |

The first ten codes come with a `KithwireApiError` or one of its subclasses. These errors have `status`, `message` (the `error` text from the gateway), `body`, and `retryAfter` (the seconds from `Retry-After`, if present).

Use the guards to tell errors apart:

- `isKithwireError(error)` matches any error from this package.
- `isKithwireError(error, code)` matches exactly that code and narrows the type to its class.
- `isKithwireApiError(error)` matches any HTTP error status.

```ts
import { isKithwireError } from "@kithwire/server";

async function addMember(channelId: string, userId: string) {
  try {
    await kithwire.channels.participants.add(channelId, { userId, role: "member" });
    return { added: true };
  } catch (error) {
    if (isKithwireError(error, "channel_full"))
      return { added: false, limit: error.maxMembers };
    if (isKithwireError(error, "not_found")) return { added: false };
    throw error;
  }
}
```

A code matches exactly: `"bad_request"` does not match a full Channel.

The package also exports the classes, but `instanceof` works only within one copy of the package. A process can load two copies, such as ESM with CJS or two versions. The guards recognize errors from both, so use them in shared libraries.

The SDK refuses an invalid argument before it sends a request. Examples are an empty id, an invalid timestamp, `before` together with `after`, and a malformed `requestId`. The call then rejects with a plain `TypeError`, not a `KithwireError`.

## Retries

The SDK retries a request only when a repeat cannot do the operation twice. The first request must also have failed in one of these ways:

- HTTP 429, 502, 503, or 504.
- A network error.
- No response within `attemptTimeoutMs`.

| Retried (up to `maxRetries`, default 2) | Sent once |
|---|---|
| Every read | `users.sessions.issue` (each call issues a new session) |
| `users.upsert`, `users.setStatus`, `application.update`, `policy.replace`, `channels.update`, `apiKeys.update` | `channels.create` (each call creates a new Channel) |
| `channels.participants.add` (an upsert), `channels.participants.remove`, `channels.admins.assign`, `channels.admins.remove` | `apiKeys.create`, `apiKeys.roll` |
| `sessions.revoke`, `users.sessions.revokeAll`, `channels.messages.delete` | `apiKeys.revoke` |

The wait before a retry is half of the exponential backoff plus a random part of the other half. The backoff starts at `baseDelayMs` (250), doubles each time, and stops at `maxDelayMs` (5000). The wait is never shorter than `Retry-After`.

If `Retry-After` is longer than `maxDelayMs`, the SDK does not wait. The call rejects with the error and its `retryAfter`. A job queue can then reschedule the work, and a request handler does not block. To disable retries, set `retry: { maxRetries: 0 }`.

A repeated revocation, removal, or deletion returns success again, so the SDK can retry it safely. `apiKeys.revoke` is the exception. A revoked key returns 404, the same as a key that never existed.

A retry could thus change a successful revocation into `KithwireNotFoundError`. If the SDK read that 404 as success, it would hide a wrong key id. For this reason, the SDK sends `apiKeys.revoke` once, and a 404 always means that no such unrevoked key exists.

When a call that is sent once fails without a response (`timeout`, `network`, or `aborted`), you cannot know if the operation completed:

- For `channels.create`, keep your own record of the purpose of the Channel, like the ticket above. Check that record before you create the Channel again.
- For `apiKeys.revoke`, repeat the call yourself. `not_found` then means that the key is gone.

## Versions

The types in `src/generated/admin-api.ts` come from `packages/gateway/openapi.json`, and the compiler ties every public type to them. These commands keep them correct:

- `pnpm --filter @kithwire/server generate` writes the file again.
- `generate:check` fails if the file is stale, and `pnpm openapi:check` includes that check.
- `pnpm --filter @kithwire/server typecheck` compiles the TypeScript examples in this README and in `docs/server-sdk.md` against the source (`scripts/check-docs.mjs`).

The SDK validates each response and does not cast it. It ignores a field that a newer gateway adds. A missing field, a wrong type, or an unknown enum value rejects with `KithwireResponseError`. Use the package version that matches the version of your gateway.

The `actorType` of an audit event is `operator` or `api_key`. The type also includes `legacy_service`, which marks rows from before API keys existed. The gateway no longer writes this value, so a new database never contains it.

## Testing your code

Pass your own `fetch` to `createKithwireServer`, and your tests need no network:

```ts
import { createKithwireServer } from "@kithwire/server";

const kithwire = createKithwireServer({
  baseUrl: "https://kithwire.test",
  apiKey: "kithwire_sk_test",
  applicationId: "acme",
  fetch: async () =>
    Response.json({
      token: "t",
      session_id: "s",
      expires_at: Date.parse("2027-01-01T00:00:00Z"),
    }),
});

const session = await kithwire.users.sessions.issue("alice");
session.expiresAt; // "2027-01-01T00:00:00.000Z"
```

A second argument (`KithwireServerDeps`) replaces the timer, clock, randomness, and request ids. Timeouts and retry waits then become deterministic.
