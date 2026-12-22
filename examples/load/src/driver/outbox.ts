import type { MessageSendFrame } from "@kithwire/chat-core";
import type { SendOutcome } from "../accounting/ledger";
import type { Cohort } from "../plan";

export interface PendingSend {
  frame: MessageSendFrame;
  cohort: Cohort;
  sentAt: number;
  replayed: boolean;
}

export type Settled = (
  pending: PendingSend,
  outcome: Exclude<SendOutcome, "sent">,
  code?: number,
) => void;

/** Sends awaiting their ack, keyed by ref; each settles exactly once, at the latest when its ack times out. */
export class Outbox {
  private readonly pending = new Map<
    string,
    { send: PendingSend; timer: NodeJS.Timeout }
  >();
  private emptied: Array<() => void> = [];

  constructor(
    private readonly ackTimeoutMs: number,
    private readonly settled: Settled,
  ) {}

  get size(): number {
    return this.pending.size;
  }

  track(send: PendingSend): void {
    const timer = setTimeout(
      () => this.settle(send.frame.ref, "timeout"),
      this.ackTimeoutMs,
    );
    this.pending.set(send.frame.ref, { send, timer });
  }

  /** Settles the send `ref` names, if it is still pending. */
  settle(
    ref: string,
    outcome: Exclude<SendOutcome, "sent">,
    code?: number,
  ): boolean {
    const entry = this.pending.get(ref);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(ref);
    this.settled(entry.send, outcome, code);
    if (this.pending.size === 0) {
      const waiting = this.emptied;
      this.emptied = [];
      for (const resolve of waiting) resolve();
    }
    return true;
  }

  /** The still-pending sends, marked as replays; they keep their ref, client_msg_id and timeout. */
  replays(): PendingSend[] {
    return [...this.pending.values()].map(({ send }) => {
      send.replayed = true;
      return send;
    });
  }

  whenEmpty(): Promise<void> {
    if (this.pending.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.emptied.push(resolve));
  }
}
