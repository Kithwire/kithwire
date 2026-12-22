/**
 * Compile-only consumer fixture: the documented `agent/channels/kithwire.ts`
 * usage, checked against the real `eve` package (pinned in devDependencies)
 * by `pnpm typecheck`. Nothing imports this file; Eve itself needs Node 24,
 * so it is never executed here. No `any` escape hatches: if Eve's types
 * drift from `../types.ts`, this file stops compiling.
 */
import { defineChannel, POST } from "eve/channels";
import { kithwireChannel } from "../channel";

// Eve requires the channel as the module's default export; this repo's lint
// forbids default exports, so the fixture uses a named one. The call is what
// is being typechecked.
export const kithwire = defineChannel(
  kithwireChannel({
    POST,
    gatewayUrl: "http://localhost:3100",
    tokenProvider: async () => "agent-jwt",
    agentUserId: "agent-eve",
    selfUrl: "http://127.0.0.1:2000",
    inboundSecret: "local-inbound-secret",
    autoConnect: false,
  }),
);
