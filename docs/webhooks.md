# Webhooks

Kithwire sends signed JSON events to your server with HTTP `POST`. Each Application can have up to 20 endpoints. Use them for stateless Agents, analytics, or push notifications from your own server.

## Event envelope and types

Every delivery contains one JSON envelope:

```json
{
  "id": "0b7f7c9e-3f0e-8a61-8d0c-2f1f8a3b9c11",
  "type": "message.new",
  "application_id": "demo",
  "created_at": "2026-12-04T10:15:30.123Z",
  "data": { }
}
```

The `id` is the same for every endpoint and every retry, so use it to remove duplicates. Ignore event types and fields that you do not know, because later versions can add more.

| `type` | Trigger | `data` fields |
|---|---|---|
| `message.new` | New Message | `channel_id`, `channel_type`, `message`, `offline_user_ids` |
| `message.updated` | Edited Message, or a recorded Card Action | `channel_id`, `channel_type`, `message` |
| `message.deleted` | Deleted Message | `channel_id`, `channel_type`, `message` (never includes content) |
| `card.actioned` | Recorded Card Action (`sequence` starts at `1`) | `channel_id`, `channel_type`, `message`, `user_id`, `sequence`, `at` (plus `action`, `data` when `include_content` is on) |
| `participant.joined` | New Channel member | `channel_id`, `channel_type`, `user_id`, `role`, `joined_at` |
| `participant.left` | Member who left, or whom somebody removed | `channel_id`, `channel_type`, `user_id` |

**Events carry no content by default.** `message` contains only routing fields: `id`, `channel_id`, `sender_id`, `type`, `custom_type`, `parent_id`, `client_msg_id`, `created_at`, and `updated_at`. It never contains the text, custom metadata, or attachment names. To include them, set `include_content: true`, which needs both `webhooks.manage` and `messages.read`. Attachment download URLs are never in a payload, because a presigned URL can expire before a retry.

**A subscription starts when you make it.** An endpoint receives only the events recorded *after* you created it, enabled it, or subscribed it to that type. In the same way, it receives content only for events recorded while `include_content` was on.

**Changes also apply to queued deliveries.** Suppose that you disable or delete an endpoint, rotate its secret, or turn off `include_content`. The gateway applies the change before it sends any queued delivery.

## Request headers and verification

```text
POST /your/path HTTP/1.1
Content-Type: application/json
User-Agent: Kithwire-Webhooks/1
X-Kithwire-Event-Id: 0b7f7c9e-3f0e-8a61-8d0c-2f1f8a3b9c11
X-Kithwire-Event-Type: message.new
X-Kithwire-Delivery-Attempt: 1
X-Kithwire-Signature: t=1796379330,v1=5d0c…(64 hex characters)
```

Respond with any **2xx** status within 10 s (`WEBHOOK_TIMEOUT_MS`), and do slow work after the response. Any other status, a redirect, a timeout, or a network error causes a retry.

`X-Kithwire-Signature` has the format `t=<unix seconds>,v1=<hex>`, where `v1 = HMAC-SHA256(secret, "<t>.<raw body>")`. To verify a request:

1. Compute the HMAC over the **raw bytes** of the body, before you parse the JSON.
2. Compare it in constant time with each `v1` value. Accept up to 4 values.
3. Reject a timestamp that differs from your clock by more than ±5 minutes.

These resources help you with verification:

- **TypeScript / Edge:** Call `verifyWebhookSignature` from `@kithwire/server/webhooks` ([Server SDK](server-sdk.md#7-webhooks)).
- **Test vector:** Use the secret `whsec_dGVzdC1zZWNyZXQtZm9yLWRvY3M`, the timestamp `1700000000`, and the body `{"id":"7b0c7a52-6d0e-4a61-9d0c-2f1f8a3b9c11","type":"message.new"}`. The result is `v1 = 546b7111333db66c14a96831a7bf9b6b265b05e4558dbe1978069f42cf16dcad`.

A new secret replaces the old one immediately. To roll a secret without downtime:

1. Prepare your receiver to accept two secrets at the same time.
2. Roll the secret, and deploy the new value next to the old one.
3. Remove the old secret from the receiver.

<details>
<summary>Dependency-free Node.js receiver example</summary>

```js
// WEBHOOK_SECRET=whsec_… node receiver.mjs
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const SECRET = process.env.WEBHOOK_SECRET;
const TOLERANCE_SECONDS = 300;

export function verify(secret, header, body, now = Math.floor(Date.now() / 1000)) {
  const match = /^t=(\d{1,15})((?:,v1=[0-9a-f]{64})+)$/.exec(header ?? "");
  if (!match) return false;
  const [, timestamp, list] = match;
  const given = list.split(",").slice(1).map((entry) => entry.slice(3));
  if (given.length > 4) return false;
  if (Math.abs(now - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest();
  return given.some((hex) => timingSafeEqual(expected, Buffer.from(hex, "hex")));
}

const seen = new Set(); // Use a shared store across replicas.

createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    if (!verify(SECRET, request.headers["x-kithwire-signature"], body)) {
      response.writeHead(401).end();
      return;
    }
    const event = JSON.parse(body);
    if (!seen.has(event.id)) {
      seen.add(event.id);
      console.log(event.type, event.id);
    }
    response.writeHead(204).end();
  });
}).listen(3300, "127.0.0.1");
```

</details>

## Delivery guarantees and retries

- **At least once:** The gateway stores each event in Postgres before it sends anything, so events survive a restart. A delivery can arrive more than once. Use `event.id` to remove duplicates.
- **Backoff:** The delay between retries starts at ~10 s and doubles up to a cap of 6 h, with jitter. After 12 failures (`WEBHOOK_MAX_ATTEMPTS`, ~3–6 h total), the gateway marks the delivery `dead`. A retry that is due goes before newer events.
- **Order:** Deliveries run at the same time, so events can arrive out of order. Sort by message `id`, by Card Action `sequence`, or by `created_at`.
- **Retention:** A pending delivery expires after 7 days (`WEBHOOK_RETENTION_DAYS`, `last_error: "expired"`). The gateway deletes completed and failed deliveries 7 days after completion. Until then, you can send any delivery again from the Console or the Admin API. It keeps its original `event.id`.

## Common recipes

### Push from your own server

Kithwire can send push notifications itself through your Firebase project (see [Push notifications](push-notifications.md)). To send them from your own server instead, for example with another push service, subscribe to `message.new`, and send a push to each user in `data.offline_user_ids`. The array lists the members who can read the message and have no open socket on this gateway. It never includes the sender.

```js
if (event.type === "message.new") {
  for (const userId of event.data.offline_user_ids)
    await push(userId, { channelId: event.data.channel_id, messageId: event.data.message.id });
}
```

If you run more than one gateway, read `offline_user_ids` as *"possibly offline"*. Send a collapsible or silent push, so that an app in the foreground can hide the duplicate.

### Stateless webhook Agent

1. Subscribe to `message.new` with `include_content: false`. If the Agent sends cards, also subscribe to `card.actioned`.
2. For each event, verify the signature and skip messages from the Agent itself.
3. Read the message with `GET /channels/:id/messages?after=<id-1>&limit=1` and the session token of the Agent. A `403` means that the Agent is not a member of the channel. Acknowledge that event and skip it.
4. Reply with `POST /channels/:id/messages`. Derive `client_msg_id` from `event.id`, so that a repeated reply returns `409` and creates no second message.

For a complete Agent, see [`examples/scripts/src/webhook-agent.ts`](../examples/scripts/src/webhook-agent.ts) (`pnpm example:webhook-receiver`). For more than one replica, see [AI Agents & Streams — Webhook mode](eve-integration.md#webhook-mode-multiple-replicas).

## Destination security (SSRF protection)

The gateway checks the URL when you save it. On every delivery, it checks the resolved IP addresses again, and it never follows a redirect.

- **URL:** In production (`NODE_ENV=production`), the URL must use `https://`. The gateway rejects a URL that contains credentials.
- **Blocked addresses:** The gateway refuses loopback, RFC 1918 private ranges, CGNAT, link-local, and multicast addresses. It also refuses cloud metadata (`169.254.169.254`, `fd00:ec2::254`, `168.63.129.16`) and the IPv6 transition ranges (NAT64, 6to4, Teredo).
- **Private receivers:** For a receiver on localhost or a private network, set `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true`. This setting allows loopback, RFC 1918, Tailscale/CGNAT (except `100.100.100.200`), and IPv6 ULA (except cloud metadata). Link-local, metadata, and NAT64 addresses stay blocked.

## Managing endpoints

All routes need `webhooks.manage`. To read or turn on `include_content`, you also need `messages.read`. In TypeScript, use `kithwire.webhooks` from [`@kithwire/server`](server-sdk.md#7-webhooks).

| Route | Action |
|---|---|
| `GET /admin/v1/applications/:app/webhooks` | List all endpoints (max 20) |
| `POST /admin/v1/applications/:app/webhooks` | Create an endpoint (returns the `secret` once) |
| `GET` / `PATCH` / `DELETE …/webhooks/:id` | Read, update, or delete an endpoint |
| `POST …/webhooks/:id/roll-secret` | Replace the signing secret immediately (returns the new `secret` once) |
| `GET …/webhooks/:id/deliveries?cursor=&limit=` | List recent deliveries (`status`, `attempts`, `response_status`, `last_error`), never their payloads |
| `POST …/webhooks/:id/deliveries/:deliveryId/redeliver` | Queue a delivery again with its original `event_id` |

`last_error` is one of `http_status`, `timeout`, `connection_failed`, `tls_failed`, `name_unresolved`, `destination_refused`, `secret_unavailable`, or `expired`.

## Webhook secrets

The gateway encrypts each signing secret at rest with AES-256-GCM. It derives the encryption key from `SESSION_SIGNING_KEYS` and records its `kid`. Thus a webhook secret depends on the session signing key that sealed it. The private keys of [Firebase credentials](push-notifications.md) use the same encryption, and these steps cover them too. Before you retire that key, do these steps:

1. Add the new key to `SESSION_SIGNING_KEYS` and make it `active`. Keep the old key in `keys`.
2. Deploy the gateway. It reseals the secrets automatically every 30 s.
3. Run `pnpm webhooks:secrets` to confirm that every webhook secret and Firebase private key uses the active key. In the image, `kithwire webhooks:secrets --reseal` reseals them immediately.
4. Make sure that `kithwire_webhook_secrets_unrotated == 0` and `kithwire_push_credentials_unrotated == 0`.
5. Remove the old key from `SESSION_SIGNING_KEYS`.

If you remove the old key too early, deliveries fail with `secret_unavailable`. To recover, restore the key or roll the affected secrets. Pushes fail with `credentials_unavailable` until you restore the key or save the Firebase credentials again.

## Settings and metrics

| Setting | Default | Purpose |
|---|---|---|
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | `false` | Allows loopback and private destinations, and plain HTTP in production |
| `WEBHOOK_MAX_ATTEMPTS` | `12` | Number of requests before the gateway marks a delivery `dead` |
| `WEBHOOK_TIMEOUT_MS` | `10000` | Time limit for one full request (DNS, connect, and response) |
| `WEBHOOK_CONCURRENCY` | `16` | Requests in flight per gateway (max 25% per endpoint) |
| `WEBHOOK_RETENTION_DAYS` | `7` | Days until a pending delivery expires, and days that a completed delivery stays |

<details>
<summary>Prometheus metrics on <code>GET /metrics</code></summary>

| Metric | Meaning |
|---|---|
| `kithwire_webhook_deliveries_total{outcome}` | Deliveries by outcome: `delivered`, `failed`, `dead`, `expired`, or `released` |
| `kithwire_webhook_deliveries_pending` | Pending deliveries for all enabled endpoints (capped at 100k) |
| `kithwire_webhook_events_unexpanded` | Recorded events that wait for the worker (stays `> 0` if the worker is down) |
| `kithwire_webhook_events_oldest_age_seconds` | Age of the oldest event that waits for the worker (the gateway warns after 60 s) |
| `kithwire_webhook_secrets_unrotated` | Endpoints whose secret is sealed under a key that is not active |
| `kithwire_webhook_request_seconds` | Duration of one HTTP request |
| `kithwire_webhook_delivery_latency_seconds` | Time from event creation to the 2xx response |

</details>
