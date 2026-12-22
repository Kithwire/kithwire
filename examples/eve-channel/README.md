# @kithwire/example-eve-channel

This package is a `defineChannel` adapter for [Eve](https://eve.dev). It runs an Eve agent as an **Agent** participant in Kithwire. Members see its reasoning, activity, and text as live Streams, and they answer its questions through Agent Input cards. Kithwire stores one Message for each finished answer.

For the full guide, read [`docs/eve-integration.md`](../../docs/eve-integration.md).

```ts
// agent/channels/kithwire.ts (in your Eve app)
import { defineChannel, POST } from "eve/channels";
import { kithwireChannel } from "@kithwire/example-eve-channel";

export default defineChannel(kithwireChannel({ POST, gatewayUrl, tokenProvider, agentUserId, selfUrl, inboundSecret }));
```

| File | Role |
|---|---|
| `src/adapter.ts` | `KithwireEveAdapter` maps events between `ChatClient` and an `EveDispatcher`, so tests do not need Eve. |
| `src/channel.ts` | `kithwireChannel(config)` connects the routes, `events`, `fetchFile`, the loopback dispatcher, and the Kithwire connection. |
| `src/webhook.ts` | Webhook mode (`webhook: { secret, claims }`). `POST /kithwire/webhook` verifies the delivery, claims its event id, and reads the Message as the Agent. Replicas thus run only one turn per Message. A duplicate gets 409 while the first delivery runs, and an acknowledgment only after the first delivery completes. |
| `src/frame-scheduler.ts` | `StreamFrameScheduler` gives each Agent one outbound budget: by default, 8 frames/s across all Kinds and channels. It sends `stream.end` first and keeps only the latest snapshot per channel and Kind. |
| `src/message-sender.ts` | `MessageSender` retries a Message that the gateway rate-limits (4029) or does not acknowledge. It keeps the same `clientMsgId` and the order of the channel. At the deadline, it sends `UndeliveredMessageError` to `onError`. |
| `src/__fixtures__/eve-consumer.ts` | Compile-only fixture. It checks the types of `defineChannel(kithwireChannel(...))` against the real `eve` package. |
| `src/types.ts` | Copy of the structure of the Eve API that this package uses, checked against `eve@0.58`. |
| `src/harness.ts` | `pnpm example:eve-harness` runs the real adapter with a scripted fake Eve session against the local gateway. |

```bash
pnpm --filter @kithwire/example-eve-channel test   # fake Eve session + fake ChatClient; rate limits over the real client and the gateway's limiter
pnpm example:eve-harness                        # after pnpm seed && pnpm example:services
```

Apps import this package as TypeScript source, like `@kithwire/chat-react-native`, so it has no build step. Your Eve app supplies its own `POST` at runtime. `eve` is a devDependency only for the compile-only fixture. Nothing here runs Eve, which needs Node 24.
