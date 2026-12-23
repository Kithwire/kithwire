# Server SDK (`@kithwire/server`)

Your backend controls authentication, Users, channels, and sessions. `@kithwire/server` gives it a typed TypeScript client for the gateway Admin API (`/admin/v1`). The client has zero dependencies and calls the standard `fetch` function. It runs on Node 20+, Bun, Deno, and edge runtimes.

[The package README](../packages/server/README.md) lists every method signature, error code, and retry rule. A backend that does not use TypeScript can call the same endpoints directly. [`packages/gateway/openapi.json`](../packages/gateway/openapi.json) defines them, and each request must carry the `Authorization: Bearer kithwire_sk_…` header.

```bash
npm install @kithwire/server
# or: pnpm add @kithwire/server
```

## 1. Create an API key and client

Create an Application in the Console, or run `pnpm app:create <id> <name>`. Then create an API key with only the grants that your backend uses:

```bash
pnpm apikey:create acme backend --grants users.write,sessions.issue,channels.write,members.write
```

The command shows the `kithwire_sk_…` secret only once. Store it on your server, and never put it in a browser or mobile bundle. For grants, key rolls, and revocation, see [Admin Console](console.md#api-keys).

```ts
import { createKithwireServer } from "@kithwire/server";

export const kithwire = createKithwireServer({
  baseUrl: process.env.KITHWIRE_GATEWAY_URL!, // the gateway's origin, no path
  apiKey: process.env.KITHWIRE_API_KEY!,
  applicationId: "acme",
});
```

`createKithwireServer` does not read environment variables. You must pass each value to it, as this example does.

## 2. Issue a session for the signed-in user

The client SDK gets its session token from your backend through the `getToken` callback. Add a route for that callback. The route authenticates the caller with your own system, updates the User profile, and returns a new token:

```ts
export async function POST(request: Request): Promise<Response> {
  const user = await currentUser(request); // your own authentication
  if (!user) return new Response(null, { status: 401 });

  await kithwire.users.upsert(user.id, { nickname: user.displayName, profileUrl: user.avatarUrl });
  const session = await kithwire.users.sessions.issue(user.id);
  return Response.json({ token: session.token, expiresAt: session.expiresAt });
}
```

- **Identity:** Always take `user.id` from your authenticated session, never from the request body. A caller who can select the ID can get a session for any User.
- **Profile:** `users.upsert` creates the User or updates it. Fields that you omit keep their stored values.
- **Rate limits:** `rateLimitMultiplier` (1–100) increases the limits of an Agent that serves many channels. To set it, your key must have both `users.write` and `users.rate_limits`.
- **Session lifetime:** A session uses the `sessionTtlSeconds` value of the Application, which is 7 days by default. For a shorter session, pass `ttlSeconds` or `expiresAt`, but never both:

```ts
await kithwire.users.sessions.issue(userId, { ttlSeconds: 15 * 60 });
await kithwire.users.sessions.issue(userId, { expiresAt: "2027-01-01T00:00:00Z" });
```

When a user signs out, revoke their sessions. Three methods remove access, each with a different scope:

- `kithwire.users.sessions.revokeAll(user.id)` closes every socket of the User and makes all their tokens invalid immediately.
- `kithwire.sessions.revoke(sessionId)` revokes one session.
- `kithwire.users.setStatus(id, "disabled")` disables the User.

## 3. Channels and participants

Your backend creates channels and manages membership, and can either store the returned UUIDs in your domain records or let clients list their authorized memberships with `GET /chat/v1/channels` (deny `channel.list` in Application policy to disable client-side discovery):

```ts
const channel = await kithwire.channels.create({
  type: "support", // free-form: your product's vocabulary
  metadata: { ticket: "T-1042" },
  participants: [
    { userId: "customer-17", role: "customer" },
    { userId: "agent-4", role: "agent" },
  ],
});

await kithwire.channels.participants.add(channel.id, { userId: "supervisor-2", role: "supervisor" });
await kithwire.channels.participants.remove(channel.id, "agent-4");
await kithwire.channels.update(channel.id, { status: "ended" });
```

- Every participant must already exist as a User.
- `role` and `metadata` describe a participant but do not give permissions. Permissions come from the Application policy (`server_managed` by default, or `collaborative`) and from `kithwire.channels.admins.assign`.
- `channels.create` is not idempotent, so the SDK never retries it.

## 4. Moderation and audit

The `listAll` methods return async iterators. Each iterator gets the next page only when your loop needs it:

```ts
for await (const message of kithwire.channels.messages.listAll(channelId)) {
  if (isAbusive(message.content))
    await kithwire.channels.messages.delete(channelId, message.id);
}

for await (const event of kithwire.auditEvents.listAll({ action: "messages.delete" })) {
  console.log(event.at, event.actorType, event.actorId, event.target);
}
```

Message history starts with the newest message and goes back in time. To go forward from a known message, pass `{ after: messageId }`.

Your key must have `messages.read` to read history or attachment URLs through the Admin API. These reads are audited and fail closed: if the gateway cannot write the audit record, it does not return the content.

## 5. Deadlines and cancellation

By default, a call has 30 s in total (`timeoutMs`) and each try has 10 s (`attemptTimeoutMs`). To change these limits for one call, pass an options object as the last argument. The same object accepts a `signal` that cancels the call. It also accepts a `requestId`, which identifies the call in logs and audit records:

```ts
export async function GET(request: Request): Promise<Response> {
  const user = await currentUser(request);
  if (!user) return new Response(null, { status: 401 });

  const sessions = await kithwire.users.sessions.list(
    user.id,
    { limit: 20 },
    {
      timeoutMs: 2000, // this call in all, retries included
      signal: request.signal, // stop when the client has gone
    },
  );
  return Response.json(sessions.items);
}
```

A timeout rejects with `KithwireTimeoutError`, and an abort rejects with `KithwireAbortError`. A `requestId` must contain 1 to 128 visible ASCII characters. If the value comes from outside your code, validate it first.

## 6. Error handling and retries

The SDK retries idempotent reads and writes. It retries after a `429`, `502`, `503`, or `504` response, a network error, or a try that reaches its time limit. It sends these operations only once, because a second request is not safe:

- **Channels and sessions:** `channels.create` and `users.sessions.issue`
- **API keys:** `apiKeys.create`, `apiKeys.roll`, and `apiKeys.revoke`
- **Webhooks:** `webhooks.create`, `rollSecret`, `remove`, and `redeliver`

To identify an error, use the `isKithwireError` or `isKithwireApiError` type guard. Do not use `instanceof`, because it fails when a process loads two copies of the package:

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

## 7. Webhooks

Use the SDK to manage webhook endpoints and to send dead deliveries again. Your key must have `webhooks.manage`. If you set `includeContent: true`, the key must also have `messages.read`. For the events and their payloads, see [Webhooks](webhooks.md).

```ts
const endpoint = await kithwire.webhooks.create({
  url: "https://api.example.com/kithwire/webhook",
  events: ["message.new"],
});
await saveSecret(endpoint.id, endpoint.secret); // shown this once, and at rollSecret()

for await (const delivery of kithwire.webhooks.deliveries.listAll(endpoint.id)) {
  if (delivery.status === "dead")
    await kithwire.webhooks.deliveries.redeliver(endpoint.id, delivery.id);
}
```

Your receiver must verify each delivery before it reads the event. `@kithwire/server/webhooks` does this check with Web Crypto alone. It has zero dependencies and runs on edge runtimes:

```ts
import {
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@kithwire/server/webhooks";

export async function POST(request: Request): Promise<Response> {
  const body = await request.text();
  if (
    !(await verifyWebhookSignature({
      secret: process.env.KITHWIRE_WEBHOOK_SECRET!,
      header: request.headers.get(WEBHOOK_SIGNATURE_HEADER),
      body,
    }))
  )
    return new Response(null, { status: 401 });
  const event: { id: string; type: string; data: { offline_user_ids?: string[] } } =
    JSON.parse(body);
  if (event.type === "message.new")
    await sendPush(event.id, event.data.offline_user_ids ?? []); // dedupe on event.id
  return new Response(null, { status: 204 });
}
```

## 8. Push notifications

Use `kithwire.push` to configure [push notifications](push-notifications.md) from a script instead of the Console. Your key must have `push.manage`. If you set `includeContent: true`, the key must also have `messages.read`.

```ts
// The text of the service account key file from the Firebase console.
await kithwire.push.save({ serviceAccount: process.env.FIREBASE_SERVICE_ACCOUNT! });

const { devices } = await kithwire.push.test("user_123");
for (const device of devices)
  console.log(device.platform, device.error ?? "accepted");
```

## Boundaries and current limitations

- **Send as a User:** An API key cannot send messages. Issue a session for the User or Agent, then use a client SDK or a client REST route. See [AI Agents & Streams](eve-integration.md).
- **Deployment administration:** An API key cannot create Applications, manage Operators, or read the deployment audit log. The Deployment owner does this work in the Console.
- **Reference usage:** [`examples/scripts/src/dev-seed.ts`](../examples/scripts/src/dev-seed.ts) and [`examples/scripts/src/token-backend.ts`](../examples/scripts/src/token-backend.ts) show the SDK in a small backend.

**Not yet supported:**

- System notices from your server without a User session
- A list of the channels of one User (keep this list in your own database)
- Idempotency keys on create endpoints
- Bulk updates of Users and participants
