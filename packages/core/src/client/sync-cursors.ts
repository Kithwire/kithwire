import { SYNC_BATCH_MAX } from "../protocol/limits";
import type { SyncRequestFrame } from "../protocol/frames";

/**
 * The newest message id seen per channel, the cursor a reconnect syncs from,
 * and the cursor last requested per channel.
 */
export class SyncCursors {
  private newest = new Map<string, number>();
  private requested = new Map<string, number>();

  track(channelId: string, messageId: number): void {
    if (messageId > this.of(channelId)) this.newest.set(channelId, messageId);
  }

  of(channelId: string): number {
    return this.newest.get(channelId) ?? 0;
  }

  noteRequested(request: SyncRequestFrame): void {
    for (const { channel_id, last_msg_id } of request.channels)
      this.requested.set(channel_id, last_msg_id);
  }

  /** Whether a page ending at `lastId` moved past the cursor last requested. */
  advancesRequest(channelId: string, lastId: number): boolean {
    return lastId > (this.requested.get(channelId) ?? 0);
  }

  snapshot(): ReadonlyMap<string, number> {
    return new Map(this.newest);
  }

  clear(): void {
    this.newest.clear();
    this.requested.clear();
  }
}

export interface SyncScope {
  /** Newest message id seen per channel. */
  cursors: ReadonlyMap<string, number>;
  /** Channels whose latest page is being recovered over REST instead. */
  recovering: ReadonlySet<string>;
  /** Channels of sends still awaiting acknowledgement. */
  pendingSendChannels: Iterable<string>;
}

/**
 * The sync requests a reconnect sends: every tracked cursor, recovering
 * channels first, plus a full sync of any channel with an unacknowledged send
 * that is neither tracked nor recovering, in batches the gateway accepts.
 */
export function buildSyncRequests(
  { cursors, recovering, pendingSendChannels }: SyncScope,
  batchSize = SYNC_BATCH_MAX,
): SyncRequestFrame[] {
  const lastIds = new Map<string, number>();
  for (const channelId of recovering) {
    const cursor = cursors.get(channelId) ?? 0;
    if (cursor > 0) lastIds.set(channelId, cursor);
  }
  for (const [channelId, cursor] of cursors) lastIds.set(channelId, cursor);
  for (const channelId of pendingSendChannels)
    if (!recovering.has(channelId) && !lastIds.has(channelId))
      lastIds.set(channelId, 0);
  const channels = [...lastIds].map(([channel_id, last_msg_id]) => ({
    channel_id,
    last_msg_id,
  }));
  const requests: SyncRequestFrame[] = [];
  for (let offset = 0; offset < channels.length; offset += batchSize)
    requests.push({
      type: "sync.request",
      channels: channels.slice(offset, offset + batchSize),
    });
  return requests;
}
