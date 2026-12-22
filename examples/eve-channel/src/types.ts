/**
 * The slice of Eve's channel API (`eve/channels`) this adapter reads. Eve's
 * payloads carry more (sequence, turnId, …); declaring only what is read keeps
 * the tests and the harness free of Eve's bookkeeping. Compatibility is
 * checked by the compiler: `__fixtures__/eve-consumer.ts` hands `kithwireChannel`
 * to Eve's real `defineChannel`.
 */
import type { ChatClient } from "@kithwire/chat-core";
import type { TurnPolicy } from "eve/channels";
import type { SendRetryOptions } from "./message-sender";

export type { TurnPolicy };

// ── Eve event payloads (the `data` argument of a channel event handler) ─────

export interface EveActionRequest {
  callId: string;
  kind: string;
  /** Present on `tool-call` actions. */
  toolName?: string;
}

export type EveActionPresentation = Readonly<
  Record<string, { readonly label?: string }>
>;

export interface EveActionsRequested {
  actions: readonly EveActionRequest[];
  presentation?: EveActionPresentation;
}

export interface EveActionResult {
  result: { callId: string; toolName?: string };
  status: "completed" | "failed" | "rejected";
  presentation?: EveActionPresentation;
}

export interface EveInputOption {
  id: string;
  label: string;
  description?: string;
  style?: "danger" | "default" | "primary";
}

export interface EveInputRequest {
  requestId: string;
  kind: "question" | "session-limit" | "tool-approval";
  prompt: string;
  options?: readonly EveInputOption[];
  allowFreeform?: boolean;
  action: { callId: string; toolName: string };
}

export interface EveInputResponse {
  requestId: string;
  optionId?: string;
  text?: string;
}

export interface EveMessageCompleted {
  message: string | null;
  /** `"tool-calls"` marks interim narration before a tool call. */
  finishReason: string;
}

export interface EveFailure {
  code: string;
  message: string;
}

// ── Eve channel surface ─────────────────────────────────────────────────────

/**
 * `auth` option of `send` / `respond`: who caused this input. Mirrors Eve's
 * `SessionAuthContext`, where `attributes` is required.
 */
export interface EveAuth {
  readonly authenticator: string;
  readonly principalType: string;
  readonly principalId: string;
  readonly attributes: Readonly<Record<string, string | readonly string[]>>;
}

export type EveUserContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | { type: "file"; data: URL; mediaType: string; filename?: string }
    >;

/** What `from(address)` returns inside an Eve route handler. */
export interface EveSource {
  send(
    message: EveUserContent,
    options: { auth: EveAuth | null; turnPolicy?: TurnPolicy },
  ): Promise<unknown>;
  respond(
    responses: readonly EveInputResponse[],
    options: { auth: EveAuth | null },
  ): Promise<unknown>;
}

export interface EveRouteArgs {
  from(address: string): EveSource;
}

export type EveRouteHandler = (
  request: Request,
  args: EveRouteArgs,
) => Promise<Response>;

/**
 * Eve's `POST(path, handler)` route helper, injected by the Eve app. The
 * route type it returns (`HttpRouteDefinition`) flows through to
 * `kithwireChannel`'s `routes`, which is how `defineChannel` accepts them.
 */
export type EveRouteFactory<TRoute> = (
  path: string,
  handler: EveRouteHandler,
) => TRoute;

/** Second argument of every event handler; the address is the Kithwire channel id. */
export interface EveChannelContext {
  continuation?: { token: string };
}

// ── Adapter configuration ───────────────────────────────────────────────────

export interface KithwireAdapterOptions {
  /** Kithwire user id of the Agent. Its own messages and card actions are ignored. */
  agentUserId: string;
  /** Minimum gap between two snapshots of the same channel + Kind. Default 300. */
  coalesceMs?: number;
  /**
   * Stream frames this Agent sends per trailing second across all Kinds and
   * channels, `stream.end` included. The gateway allows 10 per user; default 8.
   */
  framesPerSecond?: number;
  /** Part of that budget kept for `stream.end`, so cancellation is never queued. Default 2. */
  endReserve?: number;
  /** Fold the turn's reasoning into the final Message. Default false. */
  persistReasoning?: boolean;
  /**
   * Whether answers to Agent Input cards arrive on this process's socket
   * (default) or by webhook, where the card itself names its request.
   */
  answersOver?: "socket" | "webhook";
  /**
   * How a Message the gateway rate-limits (4029) or does not acknowledge is
   * retried: 1 s doubling to 10 s with jitter, for up to 60 s, by default.
   */
  sendRetry?: SendRetryOptions;
}

/**
 * How the adapter hands Kithwire input to Eve. Inside an Eve app this is the
 * loopback route (`from()` only exists in route handlers); in tests and the
 * harness it is a fake session.
 */
export interface EveDispatcher {
  send(
    channelId: string,
    message: EveUserContent,
    auth: EveAuth,
  ): Promise<void>;
  respond(
    channelId: string,
    responses: readonly EveInputResponse[],
    auth: EveAuth,
  ): Promise<void>;
}

/**
 * What a claim store answers for an event id:
 * - `claimed`: this delivery handles the event, under `token`, which names
 *   this claim and no other;
 * - `processing`: another delivery holds it and has not finished, so nobody
 *   may tell Kithwire yet that the event was handled;
 * - `done`: it was handled.
 */
export type WebhookClaim =
  | { readonly status: "claimed"; readonly token: string }
  | { readonly status: "processing" }
  | { readonly status: "done" };

/**
 * Which webhook deliveries this process (or another replica) took, by event
 * id, across every replica sharing the store. `claim` answers `claimed` to
 * one delivery at a time; `complete` records that its turn ran, after which
 * every claim answers `done`; `release` gives the id back when handling
 * failed, so Kithwire's retry is handled. A `claimed` id that is neither
 * completed nor released (its replica died) must become claimable again
 * after a lease, and then belongs to the delivery that claims it next:
 * `complete` and `release` change the id only while `token` is still its
 * claim's, so a handler that outlived its lease cannot erase its
 * successor's claim. With Redis: `SET key <token> NX PX <lease>` to claim,
 * and a script that compares the value with the token before
 * `SET key done` (complete) or `DEL key` (release).
 */
export interface WebhookClaims {
  claim(eventId: string): Promise<WebhookClaim>;
  complete(eventId: string, token: string): Promise<void>;
  release(eventId: string, token: string): Promise<void>;
}

/** Receive Kithwire input over a signed webhook instead of the socket. */
export interface KithwireWebhookConfig {
  /** The webhook endpoint's signing secret (`whsec_…`). */
  secret: string;
  /** Default: claims held in this process, enough for one replica. */
  claims?: WebhookClaims;
  /** Accepted age of a signature, in seconds. Default 300. */
  toleranceSeconds?: number;
}

/** How Kithwire input reaches Eve: the loopback route, or a signed webhook. */
export type KithwireInboundConfig =
  | {
      /** Base URL this Eve app answers on, for the loopback route. */
      selfUrl: string;
      /** Shared secret guarding the loopback routes. */
      inboundSecret: string;
      webhook?: undefined;
    }
  | {
      /**
       * Kithwire POSTs `message.new` and `card.actioned` to `/kithwire/webhook`;
       * the socket is kept for Streams and Messages only, and there is no
       * loopback route.
       */
      webhook: KithwireWebhookConfig;
      selfUrl?: undefined;
      inboundSecret?: undefined;
    };

export type KithwireChannelConfig<TRoute = unknown> =
  KithwireChannelOptions<TRoute> & KithwireInboundConfig;

export interface KithwireChannelOptions<TRoute = unknown>
  extends KithwireAdapterOptions {
  /** Eve's `POST` from `eve/channels`. */
  POST: EveRouteFactory<TRoute>;
  /** Kithwire gateway REST base URL, e.g. `http://localhost:3100`. */
  gatewayUrl: string;
  /** Returns the product-minted Agent JWT. Called on every (re)connect. */
  tokenProvider: () => Promise<string>;
  /** Default `"steer"`. */
  turnPolicy?: TurnPolicy;
  /**
   * Origins `fetchFile` may download from, e.g. the S3 / RustFS endpoint that
   * signs Kithwire attachment URLs. Unset: every attachment URL is fetched.
   */
  attachmentOrigins?: string[];
  /** Connect to Kithwire when the channel module loads. Default true. */
  autoConnect?: boolean;
  /**
   * Told about everything that could not reach Kithwire or Eve. A Message that
   * stayed undelivered after its retries arrives as `UndeliveredMessageError`.
   * Default: `console.error`.
   */
  onError?: (context: string, error: unknown) => void;
  /** Test seam: supply a client instead of building one. */
  createClient?: () => ChatClient;
}
