import type {
  ErrorFrame,
  MessageAckFrame,
  MessageSendFrame,
} from "../protocol/frames";
import { type SendIdentity, sendKey } from "../queue/offline-queue";
import type { Message } from "../types/message";
import { ErrorCodes } from "../protocol/errors";
import type { TimerHandle, Timers } from "./deps";
import { ConnectionClosedError, ProtocolError, TimeoutError } from "./errors";
import { normalizeMessageId, normalizeOptionalMessageId } from "./normalize";

interface PendingMessage {
  kind: "message";
  frame: MessageSendFrame;
  localMessage: Message;
  promise: Promise<Message>;
  resolve: (message: Message) => void;
  reject: (error: Error) => void;
  timer?: TimerHandle;
}

interface PendingCard {
  kind: "card";
  ref: string;
  resolve: () => void;
  reject: (error: Error) => void;
  timer?: TimerHandle;
}

type PendingAck = PendingMessage | PendingCard;

/**
 * Sends awaiting the gateway's answer: messages keyed by channel and
 * `client_msg_id` (what the gateway deduplicates on), Card Actions by `ref`.
 * Only messages survive a transient disconnect, since a replayed card.action
 * would record a second answer.
 */
export class PendingAcks {
  private entries = new Map<string, PendingAck>();
  private keysByRef = new Map<string, string>();

  constructor(
    private readonly clock: Timers,
    private readonly timeoutMs: () => number,
    /** Told each message send that stops waiting. */
    private readonly onMessageSettled: (
      frame: MessageSendFrame,
    ) => void = () => {},
  ) {}

  /** The send to that channel already awaiting an acknowledgement under that `client_msg_id`. */
  pendingMessage(
    send: SendIdentity,
  ): { localMessage: Message; promise: Promise<Message> } | undefined {
    const pending = this.entries.get(sendKey(send));
    return pending?.kind === "message" ? pending : undefined;
  }

  trackMessage(
    frame: MessageSendFrame,
    localMessage: Message,
  ): Promise<Message> {
    let settle!: Pick<PendingMessage, "resolve" | "reject">;
    const promise = new Promise<Message>((resolve, reject) => {
      settle = { resolve, reject };
    });
    this.add(sendKey(frame), frame.ref, {
      kind: "message",
      frame,
      localMessage,
      promise,
      ...settle,
    });
    return promise;
  }

  trackCard(ref: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.add(ref, ref, { kind: "card", ref, resolve, reject });
    });
  }

  /** Starts (or restarts) the acknowledgement deadline of one message send. */
  armMessage(send: SendIdentity): void {
    this.arm(sendKey(send));
  }

  /** Starts the acknowledgement deadline of the Card Action carrying `ref`. */
  armCard(ref: string): void {
    this.arm(ref);
  }

  private arm(key: string): void {
    const pending = this.entries.get(key);
    if (!pending) return;
    this.clock.clearTimeout(pending.timer);
    pending.timer = this.clock.setTimeout(() => {
      if (this.entries.get(key) !== pending) return;
      this.remove(key);
      pending.reject(
        pending.kind === "card"
          ? new TimeoutError("card", "Card action timeout")
          : new TimeoutError("message", "Message send timeout"),
      );
    }, this.timeoutMs());
  }

  /** The frames of the messages still awaiting an acknowledgement. */
  messageFrames(): MessageSendFrame[] {
    const frames: MessageSendFrame[] = [];
    for (const pending of this.entries.values())
      if (pending.kind === "message") frames.push(pending.frame);
    return frames;
  }

  /** Resolves the matching send; returns the confirmed message, if one was pending. */
  ackMessage(frame: MessageAckFrame): Message | undefined {
    const key = sendKey(frame);
    const pending = this.entries.get(key);
    if (pending?.kind !== "message") return undefined;
    this.settle(key, pending);
    const message: Message = {
      ...pending.localMessage,
      id: normalizeMessageId(frame.id),
      clientMsgId: frame.client_msg_id,
      createdAt: frame.created_at,
      updatedAt: frame.created_at,
      sendingStatus: "sent",
    };
    pending.resolve(message);
    return message;
  }

  ackCard(ref: string): void {
    const pending = this.entries.get(ref);
    if (pending?.kind !== "card") return;
    this.settle(ref, pending);
    pending.resolve();
  }

  /** Settles the send an error frame answers; false when its `ref` matches none. */
  settleError(frame: ErrorFrame): boolean {
    const key = frame.ref ? this.keysByRef.get(frame.ref) : undefined;
    const pending = key === undefined ? undefined : this.entries.get(key);
    if (key === undefined || !pending) return false;
    this.settle(key, pending);
    if (
      pending.kind === "message" &&
      frame.code === ErrorCodes.DUPLICATE_MESSAGE
    )
      settleDuplicate(pending, frame);
    else
      pending.reject(new ProtocolError(frame.code, frame.message, frame.ref));
    return true;
  }

  /** On connection loss: stops every deadline and fails the Card Actions. */
  pauseForReconnect(): void {
    for (const [key, pending] of this.entries) {
      this.clock.clearTimeout(pending.timer);
      if (pending.kind === "card") {
        this.remove(key);
        pending.reject(new ConnectionClosedError("Disconnected"));
      }
    }
  }

  rejectMessage(send: SendIdentity, error: Error): void {
    const key = sendKey(send);
    const pending = this.entries.get(key);
    if (pending?.kind !== "message") return;
    this.settle(key, pending);
    pending.reject(error);
  }

  rejectAll(error: Error): void {
    const entries = [...this.entries.values()];
    this.entries.clear();
    this.keysByRef.clear();
    for (const pending of entries) {
      this.clock.clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  private add(key: string, ref: string, pending: PendingAck): void {
    this.entries.set(key, pending);
    this.keysByRef.set(ref, key);
  }

  private settle(key: string, pending: PendingAck): void {
    this.clock.clearTimeout(pending.timer);
    this.remove(key);
  }

  private remove(key: string): void {
    const pending = this.entries.get(key);
    if (!pending) return;
    this.entries.delete(key);
    this.keysByRef.delete(
      pending.kind === "card" ? pending.ref : pending.frame.ref,
    );
    if (pending.kind === "message") this.onMessageSettled(pending.frame);
  }
}

/** A 4090 answers a replayed send that was stored: it carries the stored row's id. */
function settleDuplicate(pending: PendingMessage, frame: ErrorFrame): void {
  const id = normalizeOptionalMessageId(frame.id);
  if (id === undefined || frame.created_at === undefined) {
    pending.reject(new ProtocolError(frame.code, frame.message, frame.ref));
    return;
  }
  pending.resolve({
    ...pending.localMessage,
    id,
    createdAt: frame.created_at,
    // Both timestamps match so clients do not read the row as edited.
    updatedAt: frame.created_at,
    sendingStatus: "sent",
  });
}
