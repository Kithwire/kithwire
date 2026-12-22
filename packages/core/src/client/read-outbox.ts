import type { ReadUpdateFrame } from "../protocol/frames";
import type { Transport } from "../transport/types";

/** Read positions that could not be sent yet: the newest per channel. */
export class ReadOutbox {
  private unsent = new Map<string, number>();

  constructor(private readonly transport: Pick<Transport, "send">) {}

  markAsRead(channelId: string, lastReadMsgId: number): void {
    if (this.transport.send(readUpdate(channelId, lastReadMsgId))) return;
    const held = this.unsent.get(channelId) ?? 0;
    this.unsent.set(channelId, Math.max(held, lastReadMsgId));
  }

  flush(): void {
    for (const [channelId, lastReadMsgId] of this.unsent)
      if (this.transport.send(readUpdate(channelId, lastReadMsgId)))
        this.unsent.delete(channelId);
  }

  clear(): void {
    this.unsent.clear();
  }
}

function readUpdate(channelId: string, lastReadMsgId: number): ReadUpdateFrame {
  return {
    type: "read.update",
    channel_id: channelId,
    last_read_msg_id: lastReadMsgId,
  };
}
