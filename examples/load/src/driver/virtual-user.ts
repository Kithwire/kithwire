import { randomUUID } from "node:crypto";
import {
  type ClientFrame,
  type ErrorFrame,
  type MessageSendFrame,
  type ServerFrame,
  SYNC_RECOVERY_CLOSE_CODE,
  syncRecoveryChannel,
} from "@kithwire/chat-core";
import type { SendOutcome } from "../accounting/ledger";
import { delay, TimeoutError } from "../concurrency";
import type { Cohort } from "../plan";
import type { DriverContext } from "./context";
import { Outbox, type PendingSend } from "./outbox";
import {
  ConnectError,
  type ConnectFailure,
  failureKey,
  openKithwireSocket,
  type KithwireSocket,
} from "./kithwire-socket";
import { Receiver } from "./receiver";
import { SyncSession } from "./sync";
import { messageMetadata, readStreamRef } from "./tagging";

const RATE_LIMITED = 4029;
const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
const DUPLICATE = 4090;

/** One user's socket: sends tagged messages, settles their acks, records deliveries, recovers after a drop. */
export class VirtualUser {
  readonly receiver: Receiver;
  private socket: KithwireSocket | undefined;
  private generation = 0;
  private seq = 0;
  private closing = false;
  private recovering = false;
  private readonly outbox: Outbox;
  private readonly sync: SyncSession;
  // Channels a 1011 `sync:<channel>` close named, refreshed after the sync.
  private readonly hinted = new Set<string>();

  constructor(
    readonly id: string,
    private readonly token: string,
    readonly channels: readonly string[],
    private readonly context: DriverContext,
  ) {
    this.receiver = new Receiver(id, context);
    this.outbox = new Outbox(
      context.config.ackTimeoutMs,
      (send, outcome, code) => this.settled(send, outcome, code),
    );
    this.sync = new SyncSession(token, this.receiver, context);
  }

  get connected(): boolean {
    return this.socket !== undefined;
  }

  async connect(
    histogram: "connect" | "reconnect",
    startedAt: number,
  ): Promise<boolean> {
    const failure = await this.open();
    if (failure) {
      this.context.stats.error(`${histogram}.${failureKey(failure)}`);
      return false;
    }
    this.context.stats.latency(histogram, this.context.now() - startedAt);
    this.reportOnline(true);
    return true;
  }

  private reportOnline(online: boolean): void {
    this.context.ledger.addConnectivity({
      userId: this.id,
      online,
      at: this.context.now(),
    });
  }

  private async open(): Promise<ConnectFailure | undefined> {
    const { config, stats } = this.context;
    const generation = ++this.generation;
    try {
      this.socket = await openKithwireSocket(
        config.wsUrl,
        this.token,
        config.connectTimeoutMs,
        {
          onFrame: (frame) => this.onFrame(frame),
          onUnparseable: () => stats.error("unparseable"),
          onClose: (code, reason) => this.onClose(generation, code, reason),
        },
      );
      return undefined;
    } catch (error) {
      if (!(error instanceof ConnectError)) throw error;
      return error.failure;
    }
  }

  /** Retries like the native SDKs (full jitter under a ceiling from 1 s doubling to 30 s) until `deadline`. */
  private async reconnect(deadline: number): Promise<boolean> {
    const { stats, now } = this.context;
    for (let attempt = 0; !this.closing; attempt++) {
      const startedAt = now();
      const failure = await this.open();
      if (!failure) {
        stats.latency("reconnect", now() - startedAt);
        return true;
      }
      if (now() >= deadline) {
        stats.error(`reconnect.${failureKey(failure)}`);
        return false;
      }
      stats.count(`reconnect.retried.${failureKey(failure)}`);
      const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** attempt);
      await delay(Math.random() * ceiling);
    }
    return false;
  }

  /** Sends a tagged text message; false when the socket is down. */
  sendMessage(
    channelId: string,
    cohort: Cohort,
    content: string,
    clientMsgId: string = randomUUID(),
  ): boolean {
    const { config, stats, now } = this.context;
    if (!this.socket) {
      stats.count("send.skipped.disconnected");
      return false;
    }
    const sentAt = now();
    const frame: MessageSendFrame = {
      type: "message.send",
      ref: `m${++this.seq}`,
      channel_id: channelId,
      client_msg_id: clientMsgId,
      msg_type: "text",
      content,
      metadata: messageMetadata(config.runId, { sentAt, cohort }),
    };
    this.outbox.track({ frame, cohort, sentAt, replayed: false });
    this.socket.send(frame);
    stats.tick("sent");
    return true;
  }

  send(frame: ClientFrame): boolean {
    this.socket?.send(frame);
    return this.socket !== undefined;
  }

  /** Drops the TCP connection without a close handshake, as a crashed network would. */
  drop(): void {
    this.generation++;
    this.socket?.terminate();
    this.socket = undefined;
    this.reportOnline(false);
  }

  /**
   * After the socket was lost (dropped, or closed by the gateway), reconnects,
   * replays unacked sends and syncs from the last seen ids, as the SDKs do,
   * until the recovery timeout; `recovery` times loss → synced.
   */
  async recover(lostAt: number): Promise<void> {
    if (this.recovering) return;
    this.recovering = true;
    const deadline = lostAt + this.context.config.recoveryTimeoutMs;
    try {
      do await this.recoverOnce(lostAt, deadline);
      while (!this.socket && !this.closing && this.context.now() < deadline);
    } finally {
      this.recovering = false;
    }
  }

  private async recoverOnce(lostAt: number, deadline: number): Promise<void> {
    const { config, stats, now, floorId } = this.context;
    if (!(await this.reconnect(deadline))) return;
    const socket = this.socket!;
    for (const send of this.outbox.replays()) socket.send(send.frame);
    try {
      await this.sync.run(socket, this.channels, floorId, config.syncTimeoutMs);
      const hinted = [...this.hinted];
      if (await this.sync.refreshLatest(hinted))
        for (const channelId of hinted) this.hinted.delete(channelId);
      stats.latency("recovery", now() - lostAt);
      this.reportOnline(true);
    } catch (error) {
      if (!(error instanceof TimeoutError)) throw error;
      stats.error("sync.timeout");
    }
  }

  drain(): Promise<void> {
    return this.outbox.whenEmpty();
  }

  close(): void {
    this.closing = true;
    this.generation++;
    this.socket?.close();
    this.socket = undefined;
  }

  private onClose(generation: number, code: number, reason: string): void {
    if (generation !== this.generation) return;
    const hinted = syncRecoveryChannel(reason);
    if (code === SYNC_RECOVERY_CLOSE_CODE && hinted) this.hinted.add(hinted);
    this.socket = undefined;
    this.context.stats.error(`close.${code}`);
    this.reportOnline(false);
    void this.recover(this.context.now());
  }

  private onFrame(frame: ServerFrame): void {
    switch (frame.type) {
      case "message.ack":
        this.receiver.seen(frame.channel_id, Number(frame.id));
        if (!this.outbox.settle(frame.ref, "acked"))
          this.context.stats.count("ack.unmatched");
        return;
      case "error":
        return this.onError(frame);
      case "message.new":
        return this.receiver.message(frame, "live");
      case "stream.updated":
        return this.receiver.stream(frame);
      case "sync.response":
        void this.sync.response(frame);
        return;
      default:
        this.context.stats.count(`frames.${frame.type}`);
    }
  }

  private onError(frame: ErrorFrame): void {
    const { stats, ledger } = this.context;
    if (frame.ref === undefined) {
      if (frame.code === RATE_LIMITED) stats.count("rateLimited.unref");
      else stats.error(`frame.${frame.code}`);
      return;
    }
    const stream = readStreamRef(frame.ref);
    if (stream) {
      ledger.addSent({
        ...stream,
        kind: "stream",
        senderId: this.id,
        outcome: "rejected",
        cohort: "normal",
        code: frame.code,
      });
      return;
    }
    const settled =
      frame.code === DUPLICATE && frame.id !== undefined
        ? this.outbox.settle(frame.ref, "acked")
        : this.outbox.settle(frame.ref, "rejected", frame.code);
    if (!settled) stats.error(`frame.unmatched.${frame.code}`);
  }

  private settled(
    send: PendingSend,
    outcome: Exclude<SendOutcome, "sent">,
    code?: number,
  ): void {
    const { stats, ledger, now } = this.context;
    ledger.addSent({
      key: send.frame.client_msg_id,
      kind: "message",
      channelId: send.frame.channel_id,
      senderId: this.id,
      sentAt: send.sentAt,
      outcome,
      cohort: send.cohort,
      ...(code === undefined ? {} : { code }),
    });
    if (outcome !== "acked") return stats.count(`send.${outcome}`);
    const histogram = send.replayed
      ? "ack.replay"
      : send.cohort === "noisy"
        ? "ack.noisy"
        : "ack";
    stats.latency(histogram, now() - send.sentAt);
    stats.tick("acked");
  }
}
