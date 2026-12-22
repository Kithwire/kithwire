import type { StreamUpdatedFrame } from "@kithwire/chat-core";
import type { DriverContext } from "./context";
import { readMessageTag, readStreamTag } from "./tagging";

/** The fields a delivery needs, common to message.new, sync.response and REST history. */
export interface ReceivedMessage {
  id: number;
  channel_id: string;
  sender_id: string;
  client_msg_id: string;
  metadata: Record<string, unknown>;
}

/** Records one user's deliveries and the highest message id it has seen per channel (its sync cursor). */
export class Receiver {
  readonly lastSeen = new Map<string, number>();

  constructor(
    private readonly userId: string,
    private readonly context: DriverContext,
  ) {}

  seen(channelId: string, id: number): void {
    if (id > (this.lastSeen.get(channelId) ?? 0))
      this.lastSeen.set(channelId, id);
  }

  message(message: ReceivedMessage, via: "live" | "sync"): void {
    const { config, stats, ledger, now } = this.context;
    this.seen(message.channel_id, Number(message.id));
    const tag = readMessageTag(config.runId, message.metadata);
    if (!tag) return stats.count(`received.untagged.${via}`);
    // The sender holds its message from the ack on; the echo is no delivery.
    if (message.sender_id === this.userId)
      return stats.count(`received.own.${via}`);
    ledger.addDelivery({
      key: message.client_msg_id,
      kind: "message",
      channelId: message.channel_id,
      recipientId: this.userId,
      sentAt: tag.sentAt,
      via,
    });
    if (via === "sync") return stats.count("received.sync");
    stats.latency(
      tag.cohort === "noisy" ? "delivery.noisy" : "delivery",
      now() - tag.sentAt,
    );
    stats.tick("delivered");
  }

  stream(frame: StreamUpdatedFrame): void {
    const { config, stats, ledger, now } = this.context;
    const tag = readStreamTag(config.runId, frame.text);
    if (!tag || tag.streamId !== frame.stream_id)
      return stats.count("received.untagged.stream");
    ledger.addDelivery({
      key: tag.key,
      kind: "stream",
      streamId: frame.stream_id,
      streamKind: frame.kind,
      senderId: frame.sender_id,
      seq: tag.seq,
      channelId: frame.channel_id,
      recipientId: this.userId,
      sentAt: tag.sentAt,
      via: "live",
    });
    stats.latency("stream", now() - tag.sentAt);
    stats.tick("stream.received");
  }
}
