import { STREAM_KINDS, type StreamKind } from "@kithwire/chat-core";
import {
  type DeliveryRecord,
  isAccepted,
  type RecipientsOf,
  type SentRecord,
  type StreamCompletion,
  type StreamIdentity,
} from "./records";
import type { DeliveryTotals } from "./totals";

type SentSnapshot = Extract<SentRecord, { kind: "stream" }>;
type ReceivedSnapshot = Extract<DeliveryRecord, { kind: "stream" }>;

interface Snapshot {
  sent?: SentSnapshot;
  received: Map<string, { copies: number; reordered: number }>;
}

interface StreamEntry {
  snapshots: Map<number, Snapshot>;
  highest: Map<string, number>;
  completedAt?: number;
}

const streamKey = (stream: StreamIdentity, kind: StreamKind) =>
  JSON.stringify([stream.channelId, stream.senderId, stream.streamId, kind]);

export class StreamLedger {
  private readonly entries = new Map<string, StreamEntry>();
  private watermark = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly recipientsOf: RecipientsOf,
    private readonly totals: DeliveryTotals,
    private readonly countSend: (sent: SentRecord) => void,
    private readonly wasOffline: (
      recipient: string,
      from: number,
      through: number,
    ) => boolean,
    private readonly lost: (
      key: string,
      channel: string,
      recipient: string,
    ) => void,
  ) {}

  recordSent(record: SentSnapshot): void {
    this.snapshot(this.entry(record), record.seq).sent = record;
  }

  recordDelivery(record: ReceivedSnapshot): void {
    if (
      record.sentAt < this.watermark &&
      !this.entries.has(streamKey(record, record.streamKind))
    ) {
      this.totals.late++;
      return;
    }
    const entry = this.entry(record);
    const snapshot = this.snapshot(entry, record.seq);
    const seen = snapshot.received.get(record.recipientId) ?? {
      copies: 0,
      reordered: 0,
    };
    const highest = entry.highest.get(record.recipientId) ?? 0;
    if (record.seq < highest) seen.reordered++;
    seen.copies++;
    snapshot.received.set(record.recipientId, seen);
    entry.highest.set(record.recipientId, Math.max(highest, record.seq));
  }

  complete(record: StreamCompletion): void {
    for (const kind of STREAM_KINDS) {
      const entry = this.entries.get(streamKey(record, kind));
      if (entry) entry.completedAt = record.at;
    }
  }

  settle(beforeMs: number, judgedAt: number): void {
    this.watermark = Math.max(this.watermark, beforeMs);
    for (const [key, entry] of this.entries) {
      if (
        beforeMs !== Number.POSITIVE_INFINITY &&
        (entry.completedAt === undefined || entry.completedAt >= beforeMs)
      )
        continue;
      this.judge(entry, judgedAt);
      this.entries.delete(key);
    }
  }

  outstanding(): number {
    let waiting = 0;
    for (const entry of this.entries.values()) {
      const latest = this.latest(entry);
      if (!latest || !isAccepted(latest.outcome)) {
        if ([...entry.snapshots.values()].some((snapshot) => !snapshot.sent))
          waiting++;
        continue;
      }
      for (const recipient of this.recipientsOf(
        latest.channelId,
        latest.senderId,
      )) {
        if ((entry.highest.get(recipient) ?? 0) < latest.seq) {
          waiting++;
          break;
        }
      }
    }
    return waiting;
  }

  oldestSentAt(): number {
    let oldest = Number.POSITIVE_INFINITY;
    for (const entry of this.entries.values())
      for (const { sent } of entry.snapshots.values())
        if (sent) oldest = Math.min(oldest, sent.sentAt);
    return oldest;
  }

  private entry(record: SentSnapshot | ReceivedSnapshot): StreamEntry {
    const key = streamKey(record, record.streamKind);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { snapshots: new Map(), highest: new Map() };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private snapshot(entry: StreamEntry, seq: number): Snapshot {
    let snapshot = entry.snapshots.get(seq);
    if (!snapshot) {
      snapshot = { received: new Map() };
      entry.snapshots.set(seq, snapshot);
    }
    return snapshot;
  }

  private latest(entry: StreamEntry): SentSnapshot | undefined {
    let latest: SentSnapshot | undefined;
    for (const { sent } of entry.snapshots.values())
      if (sent && (!latest || sent.seq > latest.seq)) latest = sent;
    return latest;
  }

  private judge(entry: StreamEntry, judgedAt: number): void {
    const latest = this.latest(entry);
    for (const snapshot of entry.snapshots.values()) {
      const sent = snapshot.sent;
      if (!sent) {
        this.totals.orphans++;
        continue;
      }
      this.countSend(sent);
      if (!isAccepted(sent.outcome)) {
        if (snapshot.received.size > 0) this.totals.deliveredAfterFailure++;
        continue;
      }
      this.judgeSnapshot(entry, snapshot, sent, latest!, judgedAt);
    }
  }

  private judgeSnapshot(
    entry: StreamEntry,
    snapshot: Snapshot,
    sent: SentSnapshot,
    latest: SentSnapshot,
    judgedAt: number,
  ): void {
    const expected = this.recipientsOf(sent.channelId, sent.senderId);
    this.totals.expected += expected.size;
    for (const recipient of expected) {
      const seen = snapshot.received.get(recipient);
      if (seen) {
        this.totals.delivered++;
        this.totals.duplicates += seen.copies - 1;
        this.totals.reordered += seen.reordered;
      } else if (
        sent.seq !== latest.seq ||
        (entry.highest.get(recipient) ?? 0) >= latest.seq
      )
        this.totals.coalesced++;
      else if (this.wasOffline(recipient, sent.sentAt, judgedAt))
        this.totals.undeliverable++;
      else {
        this.totals.lost++;
        this.lost(sent.key, sent.channelId, recipient);
      }
    }
    for (const recipient of snapshot.received.keys())
      if (!expected.has(recipient)) this.totals.unexpectedRecipients++;
  }
}
