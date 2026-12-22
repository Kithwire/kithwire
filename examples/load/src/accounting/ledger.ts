import type { Cohort } from "../plan";
import { Connectivity } from "./connectivity";
import {
  type DeliveryTotals,
  emptyDeliveryTotals,
  emptySendTotals,
  type LedgerTotals,
  type SendTotals,
} from "./totals";
import {
  type ConnectivityRecord,
  type DeliveryRecord,
  isAccepted,
  type LedgerBatch,
  type RecipientsOf,
  type SentRecord,
  type TrafficKind,
} from "./records";
import { StreamLedger } from "./stream-ledger";

export type {
  ConnectivityRecord,
  DeliveryRecord,
  LedgerBatch,
  RecipientsOf,
  SendOutcome,
  SentRecord,
  TrafficKind,
} from "./records";

interface Entry {
  kind: TrafficKind;
  sentAt: number;
  sent?: SentRecord;
  received: Map<string, { live: number; sync: number }>;
}

const MAX_LOST_SAMPLES = 20;

/**
 * Joins what senders sent with what every recipient received, across workers,
 * in any arrival order. An entry is judged once it is older than the settle
 * watermark; deliveries for already judged entries count as late.
 */
export class Ledger {
  private readonly entries = new Map<string, Entry>();
  private watermark = Number.NEGATIVE_INFINITY;
  private readonly sends: Record<Cohort, SendTotals> = {
    normal: emptySendTotals(),
    noisy: emptySendTotals(),
  };
  private readonly deliveries: Record<TrafficKind, DeliveryTotals> = {
    message: emptyDeliveryTotals(),
    stream: emptyDeliveryTotals(),
  };
  private readonly lostSamples: LedgerTotals["lostSamples"] = [];
  private readonly connectivity = new Connectivity();

  private readonly streams: StreamLedger;

  constructor(private readonly recipientsOf: RecipientsOf) {
    this.streams = new StreamLedger(
      recipientsOf,
      this.deliveries.stream,
      (sent) => this.countSend(sent),
      (recipient, from, through) =>
        this.connectivity.wasOffline(recipient, from, through),
      (key, channelId, recipient) => this.sampleLoss(key, channelId, recipient),
    );
  }

  record(batch: LedgerBatch): void {
    for (const sent of batch.sent) this.recordSent(sent);
    for (const delivery of batch.deliveries) this.recordDelivery(delivery);
    for (const completion of batch.streamCompletions)
      this.streams.complete(completion);
    for (const change of batch.connectivity) this.recordConnectivity(change);
  }

  recordConnectivity(change: ConnectivityRecord): void {
    this.connectivity.record(change);
  }

  recordSent(record: SentRecord): void {
    if (record.kind === "stream") return this.streams.recordSent(record);
    this.entry(record).sent = record;
  }

  recordDelivery(record: DeliveryRecord): void {
    if (record.kind === "stream") return this.streams.recordDelivery(record);
    if (record.sentAt < this.watermark && !this.entries.has(record.key)) {
      this.deliveries[record.kind].late++;
      return;
    }
    const entry = this.entry(record);
    const seen = entry.received.get(record.recipientId) ?? {
      live: 0,
      sync: 0,
    };
    seen[record.via]++;
    entry.received.set(record.recipientId, seen);
  }

  /** Judges every entry sent before `beforeMs`. */
  settle(beforeMs: number, judgedAt = beforeMs): void {
    this.watermark = Math.max(this.watermark, beforeMs);
    this.streams.settle(beforeMs, judgedAt);
    this.connectivity.prune(Math.min(beforeMs, this.streams.oldestSentAt()));
    for (const [key, entry] of this.entries)
      if (entry.sentAt < beforeMs) {
        this.judge(key, entry);
        this.entries.delete(key);
      }
  }

  settleAll(): void {
    this.settle(Number.POSITIVE_INFINITY);
  }

  /** Entries still waiting for their send outcome or for an expected delivery. */
  outstanding(): number {
    let waiting = this.streams.outstanding();
    for (const entry of this.entries.values())
      if (!entry.sent || this.missing(entry, entry.sent).length > 0) waiting++;
    return waiting;
  }

  totals(): LedgerTotals {
    return structuredClone({
      sends: this.sends,
      deliveries: this.deliveries,
      lostSamples: this.lostSamples,
    });
  }

  private entry(record: SentRecord | DeliveryRecord): Entry {
    let entry = this.entries.get(record.key);
    if (!entry) {
      entry = {
        kind: record.kind,
        sentAt: record.sentAt,
        received: new Map(),
      };
      this.entries.set(record.key, entry);
    }
    return entry;
  }

  private missing(entry: Entry, sent: SentRecord): string[] {
    if (!isAccepted(sent.outcome)) return [];
    const expected = this.recipientsOf(sent.channelId, sent.senderId);
    return [...expected].filter((recipient) => !entry.received.has(recipient));
  }

  private judge(key: string, entry: Entry): void {
    const sent = entry.sent;
    if (!sent) {
      this.deliveries[entry.kind].orphans++;
      return;
    }
    this.countSend(sent);
    const totals = this.deliveries[sent.kind];
    if (!isAccepted(sent.outcome)) {
      if (entry.received.size > 0) totals.deliveredAfterFailure++;
      return;
    }
    const expected = this.recipientsOf(sent.channelId, sent.senderId);
    totals.expected += expected.size;
    for (const recipient of expected)
      this.judgeRecipient(key, sent, recipient, entry.received.get(recipient));
    for (const recipient of entry.received.keys())
      if (!expected.has(recipient)) totals.unexpectedRecipients++;
  }

  private judgeRecipient(
    key: string,
    sent: SentRecord,
    recipient: string,
    seen: { live: number; sync: number } | undefined,
  ): void {
    const totals = this.deliveries[sent.kind];
    if (seen) {
      totals.delivered++;
      if (seen.live === 0) totals.recoveredBySync++;
      totals.duplicates += Math.max(0, seen.live - 1);
    } else if (this.connectivity.isOffline(recipient)) totals.undeliverable++;
    else {
      totals.lost++;
      this.sampleLoss(key, sent.channelId, recipient);
    }
  }

  private sampleLoss(key: string, channelId: string, recipient: string): void {
    if (this.lostSamples.length < MAX_LOST_SAMPLES)
      this.lostSamples.push({ key, channelId, recipient });
  }

  private countSend(sent: SentRecord): void {
    const totals = this.sends[sent.cohort];
    totals.sent++;
    if (isAccepted(sent.outcome)) totals.accepted++;
    else if (sent.outcome === "timeout") totals.timedOut++;
    else {
      const code = String(sent.code ?? "unknown");
      totals.rejected[code] = (totals.rejected[code] ?? 0) + 1;
    }
  }
}
