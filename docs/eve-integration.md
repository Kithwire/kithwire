# AI Agents & Streams (Eve integration)

Connect an [Eve](https://eve.dev) agent, or an agent on your own runtime, to Kithwire channels as an **Agent** participant. During a turn, the agent streams its text, reasoning, and tool activity live over WebSocket. When it needs a decision from a person, it sends an interactive Action Card. When a response is complete, the agent saves it as a durable Message.

The reference adapter is in [`examples/eve-channel`](../examples/eve-channel) (`@kithwire/example-eve-channel`, tested with `eve@0.58`).

## Architecture

Each Kithwire `channel_id` maps 1:1 to one durable Eve session.

### Single-replica (WebSocket inbound)

<figure class="diagram">
<svg viewBox="0 0 820 224" role="img" aria-label="Single-replica flow. A human client sends a message through the Kithwire gateway to the Eve adapter over WebSocket. The adapter sends events to the Eve session. The adapter streams text, reasoning, activity, and final messages back over WebSocket.">
  <defs>
    <marker id="arr-ws" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor"/>
    </marker>
  </defs>
  <!-- Top row boxes -->
  <rect x="16" y="24" width="166" height="64" rx="11" class="d-node"/>
  <text x="99" y="51" text-anchor="middle" class="d-title">Human Client</text>
  <text x="99" y="70" text-anchor="middle" class="d-sub">Web · RN · iOS · Android</text>

  <rect x="316" y="24" width="184" height="64" rx="11" class="d-node d-accent"/>
  <text x="408" y="51" text-anchor="middle" class="d-title">Kithwire Gateway</text>
  <text x="408" y="70" text-anchor="middle" class="d-sub">/ws · Postgres outbox</text>

  <rect x="616" y="24" width="188" height="64" rx="11" class="d-node"/>
  <text x="710" y="51" text-anchor="middle" class="d-title">Eve Adapter (WS)</text>
  <text x="710" y="70" text-anchor="middle" class="d-sub">ChatClientImpl as Agent</text>

  <!-- Bottom right box -->
  <rect x="616" y="142" width="188" height="64" rx="11" class="d-node d-soft"/>
  <text x="710" y="169" text-anchor="middle" class="d-title">Eve Session</text>
  <text x="710" y="188" text-anchor="middle" class="d-sub">address = channel_id</text>

  <!-- Forward path -->
  <path d="M 182 44 L 311 44" class="d-edge" marker-end="url(#arr-ws)"/>
  <text x="247" y="36" text-anchor="middle" class="d-label">message.send</text>

  <path d="M 500 44 L 611 44" class="d-edge" marker-end="url(#arr-ws)"/>
  <text x="556" y="36" text-anchor="middle" class="d-label">message.new</text>

  <!-- Loopback down -->
  <path d="M 710 88 L 710 137" class="d-edge" marker-end="url(#arr-ws)"/>
  <text x="698" y="118" text-anchor="end" class="d-label">POST /kithwire/inbound</text>

  <!-- Return stream/message path -->
  <path d="M 616 174 L 408 174 L 408 93" class="d-edge d-edge-accent" marker-end="url(#arr-ws)"/>
  <text x="512" y="165" text-anchor="middle" class="d-label d-label-accent">stream.update · message.send</text>

  <path d="M 316 70 L 187 70" class="d-edge d-edge-accent" marker-end="url(#arr-ws)"/>
  <text x="249" y="87" text-anchor="middle" class="d-label d-label-accent">stream.updated</text>
  <text x="249" y="101" text-anchor="middle" class="d-label d-label-accent">message.new</text>
</svg>
</figure>

Run this mode in a long-lived Node process. The adapter keeps its WebSocket connection, the `coalesceMs` timers, and the Stream state of each turn in memory.

### Webhook mode: multiple replicas

If you run more than one Eve replica, receive inbound events through signed [Webhooks](webhooks.md). Any replica can receive an event, but a shared claim store lets only one replica run each turn. That replica streams the output over its own WebSocket connection:

<figure class="diagram">
<svg viewBox="0 0 820 264" role="img" aria-label="Multi-replica webhook flow. A human client sends a message to the Kithwire gateway. The gateway sends a signed webhook POST to an Eve replica. The replica checks the signature, claims the event ID in a shared store, and gets the message over REST. It then runs the Eve session and streams output through the Kithwire gateway over WebSocket.">
  <defs>
    <marker id="arr-wh" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor"/>
    </marker>
  </defs>
  <!-- Top row -->
  <rect x="16" y="24" width="152" height="64" rx="11" class="d-node"/>
  <text x="92" y="51" text-anchor="middle" class="d-title">Human Client</text>
  <text x="92" y="70" text-anchor="middle" class="d-sub">Web · RN · Native</text>

  <rect x="256" y="24" width="176" height="64" rx="11" class="d-node d-accent"/>
  <text x="344" y="51" text-anchor="middle" class="d-title">Kithwire Gateway</text>
  <text x="344" y="70" text-anchor="middle" class="d-sub">Signed webhooks · /ws</text>

  <rect x="616" y="24" width="188" height="64" rx="11" class="d-node"/>
  <text x="710" y="51" text-anchor="middle" class="d-title">Any Eve Replica</text>
  <text x="710" y="70" text-anchor="middle" class="d-sub">Verify HMAC · REST fetch</text>

  <!-- Shared claims box -->
  <rect x="404" y="156" width="174" height="62" rx="11" class="d-node d-soft"/>
  <text x="491" y="182" text-anchor="middle" class="d-title">Shared Claim Store</text>
  <text x="491" y="201" text-anchor="middle" class="d-sub">Redis / DB · 1 winner</text>

  <!-- Executing replica / session -->
  <rect x="616" y="156" width="188" height="62" rx="11" class="d-node d-soft"/>
  <text x="710" y="182" text-anchor="middle" class="d-title">Eve Session Turn</text>
  <text x="710" y="201" text-anchor="middle" class="d-sub">Executing replica's WS</text>

  <!-- Forward arrows -->
  <path d="M 168 44 L 251 44" class="d-edge" marker-end="url(#arr-wh)"/>
  <text x="210" y="36" text-anchor="middle" class="d-label">send</text>

  <path d="M 432 44 L 611 44" class="d-edge" marker-end="url(#arr-wh)"/>
  <text x="522" y="36" text-anchor="middle" class="d-label">POST /kithwire/webhook</text>
  <text x="522" y="61" text-anchor="middle" class="d-sub-label">signed · retried</text>

  <!-- Claim arrow -->
  <path d="M 664 88 L 664 118 L 491 118 L 491 151" class="d-edge" marker-end="url(#arr-wh)"/>
  <text x="578" y="110" text-anchor="middle" class="d-label">claim(event_id)</text>

  <!-- Down to session -->
  <path d="M 738 88 L 738 151" class="d-edge" marker-end="url(#arr-wh)"/>
  <text x="728" y="136" text-anchor="end" class="d-label">from(channel_id)</text>

  <!-- Return stream/message path -->
  <path d="M 710 218 L 710 244 L 344 244 L 344 93" class="d-edge d-edge-accent" marker-end="url(#arr-wh)"/>
  <text x="526" y="236" text-anchor="middle" class="d-label d-label-accent">stream.update · message.send</text>

  <path d="M 256 70 L 173 70" class="d-edge d-edge-accent" marker-end="url(#arr-wh)"/>
  <text x="212" y="86" text-anchor="middle" class="d-label d-label-accent">live stream</text>
</svg>
</figure>

```ts title="agent/channels/kithwire.ts"
export default defineChannel(
  kithwireChannel({
    POST,
    gatewayUrl,
    tokenProvider,
    agentUserId,
    webhook: { secret: process.env.KITHWIRE_WEBHOOK_SECRET, claims },
  }),
);
```

1. Create a webhook endpoint at `https://<eve-app>/kithwire/webhook` with `include_content: false`. Subscribe it to `message.new` and `card.actioned`. The adapter reads each message and its presigned attachment URLs over REST as the Agent.
2. Give all replicas the same `webhook.claims` store, for example Redis with `SET NX PX 60000`. The store must obey the claim contract below. The built-in `createMemoryClaims` works for only one replica.
3. If you run more than 5 replicas, increase `WS_MAX_CONNECTIONS_PER_USER` (default `5`). Each replica holds one Agent socket.

**Claim contract:** `claim(eventId)` returns `{ status: "claimed", token }`, or a `status` of `"processing"` or `"done"`. Each claim has a lease that expires. `complete` and `release` change a claim only if the caller holds its current token.

**Delivery guarantee:** While one replica handles an event, the adapter answers each duplicate with `409`. Kithwire then retries, so a crash of the first handler does not lose the event. If a handler fails, the adapter releases the claim and returns `500`.

## Provisioning the Agent

Your backend creates an Agent in the same way as a human User. The API key must have `users.write`, `users.rate_limits`, `sessions.issue`, and `members.write`. For local development, `pnpm seed` does these three steps for you:

1. Create the User with `PUT /admin/v1/applications/:app/users/:userId`. If the Agent serves many channels at the same time, set `rate_limit_multiplier`.
2. Issue a session with `POST /admin/v1/applications/:app/users/:userId/session-tokens`. Return its token from `tokenProvider`.
3. Add the Agent to each channel with `POST /admin/v1/applications/:app/channels/:channelId/participants`. Include `metadata: { agent: true }`.

The `agent` flag changes only how client SDKs show the participant. It does not bypass permissions or rate limits.

## Setup and configuration

```ts title="agent/channels/kithwire.ts"
import { defineChannel, POST } from "eve/channels";
import { kithwireChannel } from "@kithwire/example-eve-channel";

export default defineChannel(
  kithwireChannel({
    POST, // Eve's route helper, injected so the adapter has no Eve dependency
    gatewayUrl: process.env.KITHWIRE_GATEWAY_URL!, // e.g. http://localhost:3100
    tokenProvider: async () => requestKithwireAgentSession(), // backend requests it with its API key
    agentUserId: "agent-eve",
    selfUrl: process.env.EVE_SELF_URL!, // where this Eve app answers, e.g. http://127.0.0.1:2000
    inboundSecret: process.env.KITHWIRE_INBOUND_SECRET!, // ≥ 16 chars
  }),
);
```

The adapter connects when Eve loads the channel module. If your app loads channel modules lazily, call `POST /kithwire/connect` once after startup. Send the inbound secret in the `x-kithwire-inbound-secret` header.

| Option | Default | Purpose |
|---|---|---|
| `POST`, `gatewayUrl`, `tokenProvider`, `agentUserId` | required | The Eve route helper, the gateway origin, the callback that returns a session token, and the User ID of the Agent. The adapter ignores messages and actions from this ID. |
| `selfUrl`, `inboundSecret` | required without `webhook` | The loopback base URL and a secret of at least 16 characters (`x-kithwire-inbound-secret`). Keep `/kithwire/inbound` and `/kithwire/connect` private. |
| `webhook` | unset | `{ secret, claims?, toleranceSeconds? }`. Starts webhook mode for multiple replicas. |
| `turnPolicy` | `"steer"` | `"steer"` redirects the active turn when a person sends new input. `"queue"` holds the input until the active turn finishes. |
| `coalesceMs` | `300` | The minimum time between two snapshots of the same channel and Kind. |
| `framesPerSecond` / `endReserve` | `8` / `2` | The stream frame budget that all channels share, and the part of it kept for `stream.end`. The gateway permits `10 × multiplier` frames per second for each User. |
| `persistReasoning` | `false` | Saves the reasoning in the metadata of the final Message. |
| `attachmentOrigins` | unset | The S3 or RustFS origins from which `fetchFile` can download. |
| `sendRetry` | `{ baseDelayMs: 1000, maxDelayMs: 10000, deadlineMs: 60000 }` | The backoff and deadline for messages that are rate-limited (`4029`) or not acknowledged. |
| `onError` | `console.error` | Receives adapter errors, which include `UndeliveredMessageError`. |

## Event mapping and message shapes

| Direction | Trigger | Behavior |
|---|---|---|
| Kithwire → Eve | `message.new` (non-Agent) | Downloads the file parts, then calls `from(channel_id).send(content, { auth })`. |
| Kithwire → Eve | `card.actioned` on an open `agent.input` card | Calls `from(channel_id).respond([{ requestId, optionId }])`. The first answer wins. |
| Eve → Kithwire | `turn.started` | Calls `startTyping`. |
| Eve → Kithwire | `message.appended` / `reasoning.appended` | Sends coalesced `streamMessage` snapshots of `text` and `reasoning`. If the reasoning is longer than 8,000 characters, the snapshot keeps the newest part. |
| Eve → Kithwire | `actions.requested` / `action.result` | Calls `streamMessage(kind: "activity")` with the latest 20 tool calls (`running` → `done` / `error`). |
| Eve → Kithwire | `input.requested` | Saves an Action Card with `customType: "agent.input"`. |
| Eve → Kithwire | `message.completed` | Calls `sendMessage` with `clientMsgId = streamId`, so the durable Message replaces the placeholder. |
| Eve → Kithwire | `turn.completed` / `cancelled` / `failed` | Calls `stopTyping` and `endStream`. If the turn failed, it also saves an error message. |

### Persisted message & Agent Input shapes

A final Message stores its completed tool steps in `metadata.activity`. If you set `persistReasoning`, it also stores the reasoning in `metadata.reasoning`. The adapter trims these flat `metadata` keys to the 10 KB metadata limit, and all four client SDKs show them natively. A reply of more than 5,000 characters becomes a sequence of Messages.

A request for human input is a custom Message with this shape:

```jsonc
{
  "type": "custom",
  "custom_type": "agent.input",
  "content": "How should I ship the replacement?",
  "metadata": {
    "agent": true,
    "request_id": "req_A",
    "tool_call_id": "call_9",
    "tool_name": "ask_question",
    "kind": "question",
    "allow_freeform": false,
    "title": "Eve needs your input",
    "body": "How should I ship the replacement?",
    "actions": [{ "id": "standard", "label": "Standard" }, { "id": "express", "label": "Express" }]
  }
}
```

Register `ActionCard`, or your own renderer, for `"agent.input"`. When a person selects an option, `onAction(option.id)` records the choice in `metadata._actions` and the Eve session continues.

## Messages under the rate limit

All channels of an Agent share its per-User limits, which are 30 msg/min and 10 stream frames/s by default. Each channel also has its own limit of 60 msg/min. `rateLimitMultiplier` (1–100) multiplies the per-User limits but not the channel limit. A new value applies without a reconnect. To set it, your API key must have `users.rate_limits` and `users.write`:

```ts
await kithwire.users.upsert("agent-eve", {
  nickname: "Eve",
  metadata: { agent: true },
  rateLimitMultiplier: 5,
});
```

- **Sizing formula:** Set the multiplier to `ceil(concurrent_channels × msgs_per_channel_per_min × 1.5 / R)`, where `R` is the default limit of `30`. For example, 50 active channels at ~3 msg/min need `rateLimitMultiplier: 8` (240 msg/min). Then set `framesPerSecond` to `~8 × multiplier`.
- **Burst safety net:** `MessageSender` retries each message that is rate-limited (`4029`) or not acknowledged. It uses exponential backoff with jitter until `sendRetry.deadlineMs`, and it keeps the message order in each channel. Every retry has the same `client_msg_id`, so a `4090` response counts as success.
- **Alert:** Monitor `UndeliveredMessageError`. It shows that the message rate stays above the limit that the multiplier sets.

## Try it without Eve

A scripted harness runs the real adapter against your local gateway, without an Eve installation or a model key. Start the gateway with `pnpm example:services` (see [Quickstart](site/quickstart.md)). Then run these commands:

```bash
pnpm seed
pnpm example:eve-harness   # add -- --persist-reasoning to save reasoning
# In another terminal:
pnpm example:web           # open a channel as Alice
```

Send one of these inputs to see each flow:

- Any text runs a normal streamed turn.
- `ask` sends an interactive `agent.input` card.
- `fail` stops the stream with an error and sends an error notice.
- `cancel` cancels the turn and removes the stream placeholder.

<details>
<summary>Webhook mode caveats &amp; adapter design notes</summary>

- **No per-Agent webhook filter:** An endpoint receives the events of all channels in the Application. If the Agent is not a member of the channel, its REST read returns `403` and the adapter skips the event.
- **Turn state and leases:** Keep webhook `send` fast, and set a claim lease that is longer than the dispatch time. The replica that runs `turn.started` holds the active Stream state.
- **Flat metadata and error messages:** A failure notice is a `text` message with `metadata: { agent: true, error: { code } }`. The adapter never shows internal error text.
- **Graceful shutdown:** Call `dispose()` on the channel definition. It drops queued frames, reports undelivered messages, and closes the socket.

</details>
