import type { SyncResponseFrame } from "@kithwire/chat-core";
import { chunk, withTimeout } from "../concurrency";
import type { DriverContext } from "./context";
import type { KithwireSocket } from "./kithwire-socket";
import type { Receiver, ReceivedMessage } from "./receiver";
import { restGet } from "./rest";

/** The gateway's sync.request bound (validation/schemas.ts) and REST page size cap. */
const SYNC_CHANNELS_PER_REQUEST = 100;
const PAGE_LIMIT = 100;

interface Page {
  messages: ReceivedMessage[];
  has_more: boolean;
}

const highestId = (messages: readonly ReceivedMessage[], from: number) =>
  messages.reduce((max, message) => Math.max(max, Number(message.id)), from);

/** Catch-up after a reconnect, as the SDKs do it: sync.request from the last seen id, then REST `after` pages while has_more. */
export class SyncSession {
  private readonly waiting = new Map<string, () => void>();

  constructor(
    private readonly token: string,
    private readonly receiver: Receiver,
    private readonly context: DriverContext,
  ) {}

  async run(
    socket: KithwireSocket,
    channels: readonly string[],
    floorId: number,
    timeoutMs: number,
  ): Promise<void> {
    const started = this.context.now();
    const answered = channels.map(
      (channelId) =>
        new Promise<void>((resolve) => this.waiting.set(channelId, resolve)),
    );
    for (const batch of chunk(channels, SYNC_CHANNELS_PER_REQUEST))
      socket.send({
        type: "sync.request",
        channels: batch.map((channelId) => ({
          channel_id: channelId,
          last_msg_id: Math.max(
            floorId,
            this.receiver.lastSeen.get(channelId) ?? 0,
          ),
        })),
      });
    await withTimeout(Promise.all(answered), timeoutMs, "sync");
    this.context.stats.latency("sync", this.context.now() - started);
  }

  /**
   * What the SDKs' recovery coordinator does for each channel a 1011
   * `sync:<channel>` close named: refetch its latest page, which also holds
   * messages below the sync cursor that were never delivered (fan-out runs
   * out of order). False when a page could not be read.
   */
  async refreshLatest(channels: Iterable<string>): Promise<boolean> {
    for (const channelId of channels) {
      const page = await restGet<Page>(
        this.context,
        this.token,
        `/channels/${channelId}/messages?limit=${PAGE_LIMIT}`,
      );
      if (!page.body) return false;
      for (const message of page.body.messages)
        this.receiver.message(message, "sync");
    }
    return true;
  }

  async response(frame: SyncResponseFrame): Promise<void> {
    const channelId = frame.channel_id;
    for (const message of frame.messages)
      this.receiver.message(message, "sync");
    let cursor = highestId(frame.messages, 0);
    let more = frame.has_more;
    while (more) {
      const page = await restGet<Page>(
        this.context,
        this.token,
        `/channels/${channelId}/messages?after=${cursor}&limit=${PAGE_LIMIT}`,
      );
      if (!page.body) break;
      for (const message of page.body.messages)
        this.receiver.message(message, "sync");
      cursor = highestId(page.body.messages, cursor);
      more = page.body.has_more;
    }
    this.waiting.get(channelId)?.();
    this.waiting.delete(channelId);
  }
}
