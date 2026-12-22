import {
  ChatClientImpl,
  type ClientFrame,
  type ConnectionState,
  ErrorCodes,
  type FrameDecodeError,
  type MessageSendFrame,
  type ServerFrame,
  type Transport,
} from "@kithwire/chat-core";
import { MemoryStorage } from "@kithwire/example-shared";
// The gateway's own limiter, configured exactly as `RateLimiters` does for
// Messages: 30 a minute per user across every channel, 60 a minute per channel.
import { CONFIG_DEFAULTS } from "../../../../packages/gateway/src/config";
import { GcraLimiter } from "../../../../packages/gateway/src/rate-limit/limiter";
import { MESSAGE_RATE_WINDOW_MS } from "../../../../packages/gateway/src/rate-limit/rate-limiters";
import { AGENT_ID } from "./helpers";

export interface StoredMessage {
  id: number;
  channelId: string;
  clientMsgId: string;
  content: string;
  createdAt: string;
}

/**
 * The gateway as the Agent's socket sees it, for `message.send`: the real
 * rate limiter, then one stored row per channel and `client_msg_id` (a repeat
 * answers 4090 with the stored row). Answers arrive a microtask later; other
 * frames are recorded. Time is `Date.now()`, so fake timers drive the buckets.
 */
export class ScriptedGateway implements Transport {
  state: ConnectionState = "disconnected";
  readonly stored: StoredMessage[] = [];
  /** Every frame that is not a `message.send`, in order. */
  readonly otherFrames: ClientFrame[] = [];
  /** Sends answered 4029. */
  rateLimited = 0;
  /** Repeats of a stored Message, answered 4090. */
  duplicates = 0;
  private readonly userMessages = new GcraLimiter(
    CONFIG_DEFAULTS.rateLimitMessagesPerUserPerMin,
    MESSAGE_RATE_WINDOW_MS,
  );
  private readonly channelMessages = new GcraLimiter(
    CONFIG_DEFAULTS.rateLimitMessagesPerChannelPerMin,
    MESSAGE_RATE_WINDOW_MS,
  );
  private readonly frameHandlers = new Set<(frame: ServerFrame) => void>();
  private readonly stateHandlers = new Set<(state: ConnectionState) => void>();
  private unacknowledged = 0;
  private refusing = false;
  private nextId = 1;

  /** The next `count` sends are stored, but their acknowledgement is lost. */
  loseAcks(count: number): void {
    this.unacknowledged = count;
  }

  /** Every send answers 4029 from now on, as when the bucket never has room. */
  refuseEverything(): void {
    this.refusing = true;
  }

  /** A frame from the gateway to the Agent's socket. */
  emit(frame: ServerFrame): void {
    for (const handler of [...this.frameHandlers]) handler(frame);
  }

  connect(): void {
    this.change("connected");
  }
  disconnect(): void {
    this.change("disconnected");
  }

  send(frame: ClientFrame): boolean {
    if (frame.type === "message.send")
      queueMicrotask(() => this.receive(frame));
    else this.otherFrames.push(frame);
    return true;
  }

  onFrame(handler: (frame: ServerFrame) => void) {
    this.frameHandlers.add(handler);
    return () => {
      this.frameHandlers.delete(handler);
    };
  }
  onFrameError(_handler: (error: FrameDecodeError) => void) {
    return () => {};
  }
  onRecoveryHint(_handler: (channelId: string) => void) {
    return () => {};
  }
  onStateChange(handler: (state: ConnectionState) => void) {
    this.stateHandlers.add(handler);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }

  private change(state: ConnectionState): void {
    this.state = state;
    for (const handler of [...this.stateHandlers]) handler(state);
  }

  private receive(frame: MessageSendFrame): void {
    const now = Date.now();
    const withinLimits =
      !this.refusing &&
      this.userMessages.allow(AGENT_ID, now) &&
      this.channelMessages.allow(frame.channel_id, now);
    if (!withinLimits) {
      this.rateLimited++;
      this.emit({
        type: "error",
        ref: frame.ref,
        code: ErrorCodes.RATE_LIMIT_EXCEEDED,
        message: "Rate limit exceeded",
      });
      return;
    }
    const existing = this.stored.find(
      (message) =>
        message.channelId === frame.channel_id &&
        message.clientMsgId === frame.client_msg_id,
    );
    if (existing) {
      this.duplicates++;
      this.emit({
        type: "error",
        ref: frame.ref,
        code: ErrorCodes.DUPLICATE_MESSAGE,
        message: "Duplicate message",
        id: existing.id,
        created_at: existing.createdAt,
      });
      return;
    }
    const message: StoredMessage = {
      id: this.nextId++,
      channelId: frame.channel_id,
      clientMsgId: frame.client_msg_id,
      content: frame.content,
      createdAt: new Date(now).toISOString(),
    };
    this.stored.push(message);
    if (this.unacknowledged > 0) {
      this.unacknowledged--;
      return;
    }
    this.emit({
      type: "message.ack",
      ref: frame.ref,
      id: message.id,
      channel_id: message.channelId,
      client_msg_id: message.clientMsgId,
      created_at: message.createdAt,
    });
  }
}

/** The real core client over a scripted gateway: what `kithwireChannel` builds, minus the socket. */
export function makeGatewayClient() {
  const gateway = new ScriptedGateway();
  const client = new ChatClientImpl(
    gateway,
    "http://gateway.test",
    async () => "agent-session",
    new MemoryStorage(),
  );
  gateway.connect();
  return { gateway, client };
}
