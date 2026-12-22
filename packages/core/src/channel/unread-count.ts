import { isVisibleTo } from "../cards/visibility";
import type { Channel } from "../types/channel";
import type { Message } from "../types/message";

/**
 * One channel's unread count for the signed-in user, kept from what the
 * client has seen: the highest read the gateway committed for the user (from
 * any device; `read.updated` or the stored receipts), the messages others
 * sent that arrived while the channel was tracked, and the count a snapshot
 * gave for what it covered. The client channel routes give no count (it is
 * zero) and no last message, so in practice the count is the incoming
 * messages after the user's read; a gateway that gives both is honoured up
 * to the last message it names.
 *
 * Order does not matter: a read that arrives before its message, during a
 * reload or after the user's own newer message leaves the count right.
 */
export class UnreadCounter {
  private cursor = 0;
  private readonly incoming = new Set<number>();
  private baseline = { count: 0, upTo: 0, cursorAt: 0 };

  constructor(private readonly currentUserId: () => string) {}

  /** A committed read of the user; never moves back. */
  read(lastReadMsgId: number): boolean {
    if (lastReadMsgId <= this.cursor) return false;
    this.cursor = lastReadMsgId;
    return true;
  }

  /** A message of the channel; counts when someone else sent it to the user. */
  message(message: Message): void {
    const user = this.currentUserId();
    if (
      message.id > 0 &&
      message.senderId !== user &&
      isVisibleTo(message, user)
    )
      this.incoming.add(message.id);
  }

  /**
   * A loaded snapshot. Its count stands for the messages up to its last
   * message, until a read covers that; a snapshot older than what is
   * tracked (no last message, or an older one) changes nothing.
   */
  snapshot(snapshot: Channel, tracked: Channel | null): void {
    const last = tracked?.lastMessage;
    if (last && (!snapshot.lastMessage || snapshot.lastMessage.id < last.id))
      return;
    this.baseline = {
      count: snapshot.unreadCount,
      upTo: snapshot.lastMessage?.id ?? 0,
      cursorAt: this.cursor,
    };
  }

  get count(): number {
    const { count, upTo, cursorAt } = this.baseline;
    let unread = (upTo > 0 ? this.cursor < upTo : this.cursor === cursorAt)
      ? count
      : 0;
    for (const id of this.incoming) if (id > this.cursor && id > upTo) unread++;
    return unread;
  }

  /** `channel` with this count. */
  apply(channel: Channel): Channel {
    const count = this.count;
    return channel.unreadCount === count
      ? channel
      : { ...channel, unreadCount: count };
  }

  /** Forgets everything: the next identity starts afresh. */
  reset(): void {
    this.cursor = 0;
    this.incoming.clear();
    this.baseline = { count: 0, upTo: 0, cursorAt: 0 };
  }
}
