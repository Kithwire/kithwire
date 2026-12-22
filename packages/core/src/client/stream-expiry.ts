import type { StreamIdentity } from "../types/stream";
import type { TimerHandle, Timers } from "./deps";

/** Ends a Stream locally once its sender has been silent for the idle period. */
export class StreamExpiry {
  private timers = new Map<string, TimerHandle>();

  constructor(
    private readonly clock: Timers,
    private readonly idleMs: () => number,
    private readonly onExpired: (stream: StreamIdentity) => void,
  ) {}

  arm({ channelId, streamId, senderId }: StreamIdentity): void {
    const stream = { channelId, streamId, senderId };
    this.clear(stream);
    const key = streamKey(stream);
    this.timers.set(
      key,
      this.clock.setTimeout(() => {
        this.timers.delete(key);
        this.onExpired(stream);
      }, this.idleMs()),
    );
  }

  clear(stream: StreamIdentity): void {
    const key = streamKey(stream);
    this.clock.clearTimeout(this.timers.get(key));
    this.timers.delete(key);
  }

  clearAll(): void {
    for (const timer of this.timers.values()) this.clock.clearTimeout(timer);
    this.timers.clear();
  }
}

function streamKey({ channelId, streamId, senderId }: StreamIdentity): string {
  return JSON.stringify([channelId, streamId, senderId]);
}
