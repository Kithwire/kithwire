import {
  ChatClientImpl,
  type ChatClient,
  WebSocketTransport,
} from "@kithwire/chat-core";
import { MemoryStorage } from "@kithwire/example-shared";
import { KithwireEveAdapter } from "./adapter";
import { createLoopbackDispatcher, inboundRoutes } from "./inbound";
import { webhookRoute } from "./webhook";
import type {
  EveActionResult,
  EveActionsRequested,
  EveChannelContext,
  EveDispatcher,
  EveFailure,
  EveInputRequest,
  EveMessageCompleted,
  KithwireChannelConfig,
} from "./types";

/**
 * Builds the definition for an Eve channel backed by Kithwire. Pass the result
 * to `defineChannel` in `agent/channels/kithwire.ts`:
 *
 *   import { defineChannel, POST } from "eve/channels";
 *   import { kithwireChannel } from "@kithwire/example-eve-channel";
 *
 *   export default defineChannel(kithwireChannel({ POST, ...config }));
 *
 * Needs a long-lived Eve process: the Kithwire connection and the turn state
 * behind Streams live in memory, exactly like Streams on the gateway.
 */
export function kithwireChannel<TRoute>(config: KithwireChannelConfig<TRoute>) {
  const { webhook } = config;
  requireSecrets(config);

  const client: ChatClient =
    config.createClient?.() ??
    new ChatClientImpl(
      new WebSocketTransport(),
      config.gatewayUrl,
      config.tokenProvider,
      new MemoryStorage(),
    );
  const report = config.onError ?? logError;
  const adapter = new KithwireEveAdapter(
    client,
    webhook === undefined
      ? createLoopbackDispatcher(config.selfUrl, config.inboundSecret)
      : NO_SOCKET_INPUT,
    webhook === undefined ? config : { ...config, answersOver: "webhook" },
    report,
  );

  // Subscribe exactly once for the channel's lifetime. Subscribing per
  // connection attempt would stack a listener set on every failed retry and
  // dispatch each human message to Eve once per set. With a webhook the
  // socket's `message.new` is ignored: every replica's socket gets it, and
  // each would start a turn.
  const stopAdapter = webhook === undefined ? adapter.start() : () => {};

  let connecting: Promise<void> | null = null;
  /**
   * Idempotent; a failed attempt (token provider, gateway down) can be
   * retried. The core client reconnects by itself after the first success.
   */
  const ensureConnected = (): Promise<void> => {
    connecting ??= client.connect(config.agentUserId).catch((error) => {
      connecting = null;
      throw error;
    });
    return connecting;
  };
  if (config.autoConnect ?? true) {
    ensureConnected().catch((error) =>
      report("could not connect to Kithwire", error),
    );
  }

  return {
    turnPolicy: config.turnPolicy ?? "steer",

    routes: routesFor(config, client, ensureConnected),

    events: eventHandlers(adapter, ensureConnected, report),

    /**
     * Kithwire attachments arrive as presigned GET URLs, so no credentials are
     * added. With `attachmentOrigins` set, any other origin is not fetched
     * here (`null` passes the URL through to the model provider).
     */
    async fetchFile(url: string) {
      const origins = config.attachmentOrigins;
      if (origins && !origins.includes(new URL(url).origin)) return null;
      const res = await fetch(url);
      if (!res.ok)
        throw new Error(`Kithwire attachment fetch failed: ${res.status}`);
      return {
        bytes: Buffer.from(await res.arrayBuffer()),
        mediaType: res.headers.get("content-type") ?? undefined,
      };
    },

    /** Unsubscribe, drop queued frames, and close the Kithwire connection. */
    async dispose(): Promise<void> {
      stopAdapter();
      adapter.dispose();
      connecting = null;
      await client.disconnect();
    },
  };
}

const logError = (context: string, error: unknown) =>
  console.error(`[kithwire-eve] ${context}:`, error);

function requireSecrets(config: KithwireChannelConfig<unknown>): void {
  if (config.webhook === undefined && config.inboundSecret.length < 16) {
    throw new Error("kithwireChannel: inboundSecret must be at least 16 chars");
  }
  if (config.webhook !== undefined && config.webhook.secret.length < 16) {
    throw new Error(
      "kithwireChannel: webhook.secret must be at least 16 chars",
    );
  }
}

/** The loopback and connect routes, or with a webhook only its route. */
function routesFor<TRoute>(
  config: KithwireChannelConfig<TRoute>,
  client: ChatClient,
  ensureConnected: () => Promise<void>,
): TRoute[] {
  if (config.webhook === undefined)
    return inboundRoutes(config.POST, config.inboundSecret, ensureConnected);
  return [
    webhookRoute(
      config.POST,
      client,
      config.agentUserId,
      config.webhook,
      ensureConnected,
    ),
  ];
}

/** Webhook mode never forwards from the socket, so nothing may reach this. */
const NO_SOCKET_INPUT: EveDispatcher = {
  send: () => Promise.reject(new Error("input arrives by webhook")),
  respond: () => Promise.reject(new Error("input arrives by webhook")),
};

/**
 * Every handler resolves the Kithwire channel from the session's address.
 * Errors are reported, not thrown: a handler that throws fails the Eve turn,
 * and a Kithwire outage should not cost the agent its work. A Message Kithwire did
 * not take is retried and then reported by the adapter itself.
 */
function eventHandlers(
  adapter: KithwireEveAdapter,
  ensureConnected: () => Promise<void>,
  report: (context: string, error: unknown) => void,
) {
  const on =
    <T>(handle: (channelId: string, data: T) => void | Promise<void>) =>
    async (data: T, channel: EveChannelContext) => {
      const channelId = channel.continuation?.token;
      if (!channelId) return;
      try {
        await ensureConnected();
        await handle(channelId, data);
      } catch (error) {
        report("delivering to Kithwire failed", error);
      }
    };
  return {
    "turn.started": on((id) => adapter.turnStarted(id)),
    "message.appended": on<{ messageDelta: string }>((id, data) =>
      adapter.messageAppended(id, data.messageDelta),
    ),
    "reasoning.appended": on<{ reasoningDelta: string }>((id, data) =>
      adapter.reasoningAppended(id, data.reasoningDelta),
    ),
    "actions.requested": on<EveActionsRequested>((id, data) =>
      adapter.actionsRequested(id, data),
    ),
    "action.result": on<EveActionResult>((id, data) =>
      adapter.actionResult(id, data),
    ),
    "input.requested": on<{ requests: readonly EveInputRequest[] }>(
      (id, data) => adapter.inputRequested(id, data.requests),
    ),
    "message.completed": on<EveMessageCompleted>((id, data) =>
      adapter.messageCompleted(id, data),
    ),
    "turn.completed": on((id) => adapter.turnCompleted(id)),
    "turn.cancelled": on((id) => adapter.turnCancelled(id)),
    "turn.failed": on<EveFailure>((id, data) => adapter.turnFailed(id, data)),
    "session.failed": on<EveFailure>((id, data) =>
      adapter.turnFailed(id, data),
    ),
  };
}

export { CONNECT_PATH, INBOUND_PATH } from "./inbound";
export { WEBHOOK_PATH } from "./webhook";
