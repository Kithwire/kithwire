import type { StreamEndStatus, StreamKind } from "@kithwire/chat-core";

export interface UpdateFrame {
  type: "update";
  channelId: string;
  streamId: string;
  kind: StreamKind;
  text: string;
}

export interface EndFrame {
  type: "end";
  channelId: string;
  streamId: string;
  status: StreamEndStatus;
}

export type StreamFrame = UpdateFrame | EndFrame;

export interface FrameSchedulerOptions {
  /**
   * Frames this Agent may send in any trailing second, across every Kind and
   * channel. The gateway allows 10 per user; the default leaves headroom for
   * network jitter compressing two client-side seconds into one server-side
   * window.
   */
  framesPerSecond?: number;
  /** Part of the budget only `end` frames may use, so cancellation is never queued behind snapshots. */
  endReserve?: number;
  /** Minimum gap between two snapshots of the same channel + Kind. */
  coalesceMs?: number;
  /** Clock, in milliseconds; tests pass a fake one. */
  now?: () => number;
}

const WINDOW_MS = 1000;

/**
 * One outbound Stream budget per Agent.
 *
 * The gateway's Stream bucket is per user, shared by every Kind, channel and
 * `stream.end`. Coalescing each Kind on its own is not enough: three Kinds in
 * two channels can each be well spaced and still exceed 10 frames in one
 * second. So every frame goes through this scheduler, which keeps at most one
 * pending snapshot per channel + Kind (snapshots supersede each other), sends
 * `end` frames first, and never sends more than `framesPerSecond` in any
 * trailing second.
 */
export class StreamFrameScheduler {
  private readonly limit: number;
  private readonly updateLimit: number;
  private readonly coalesceMs: number;
  private readonly pendingUpdates = new Map<string, UpdateFrame>();
  private readonly pendingEnds: EndFrame[] = [];
  private readonly sentAt: number[] = [];
  private readonly lastSentByKey = new Map<string, number>();
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (frame: StreamFrame) => void,
    options: FrameSchedulerOptions = {},
  ) {
    this.limit = options.framesPerSecond ?? 8;
    this.updateLimit = Math.max(1, this.limit - (options.endReserve ?? 2));
    this.coalesceMs = options.coalesceMs ?? 300;
    this.now = options.now ?? Date.now;
  }

  /** Channel + Kind pairs whose last snapshot still delays the next one. */
  get trackedKeys(): number {
    return this.lastSentByKey.size;
  }

  update(frame: Omit<UpdateFrame, "type">): void {
    this.pendingUpdates.set(this.key(frame.channelId, frame.kind), {
      type: "update",
      ...frame,
    });
    this.flush();
  }

  end(frame: Omit<EndFrame, "type">): void {
    // A snapshot after the end would resurrect the placeholder.
    this.dropStream(frame.channelId, frame.streamId);
    this.pendingEnds.push({ type: "end", ...frame });
    this.flush();
  }

  /** Forget pending snapshots for a channel, e.g. once its Message is sent. */
  drop(channelId: string): void {
    for (const [key, frame] of this.pendingUpdates) {
      if (frame.channelId === channelId) this.pendingUpdates.delete(key);
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pendingUpdates.clear();
    this.pendingEnds.length = 0;
  }

  private dropStream(channelId: string, streamId: string): void {
    for (const [key, frame] of this.pendingUpdates) {
      if (frame.channelId === channelId && frame.streamId === streamId) {
        this.pendingUpdates.delete(key);
      }
    }
  }

  private key(channelId: string, kind: StreamKind): string {
    return `${channelId}:${kind}`;
  }

  /** Time at which fewer than `limit` frames fall inside the trailing window. */
  private readyAt(limit: number, now: number): number {
    while (
      this.sentAt.length > 0 &&
      (this.sentAt[0] as number) <= now - WINDOW_MS
    ) {
      this.sentAt.shift();
    }
    if (this.sentAt.length < limit) return now;
    return (this.sentAt[this.sentAt.length - limit] as number) + WINDOW_MS;
  }

  private flush(): void {
    const now = this.now();
    let wake = Number.POSITIVE_INFINITY;
    this.forgetElapsedGaps(now);

    while (this.pendingEnds.length > 0) {
      const ready = this.readyAt(this.limit, now);
      if (ready > now) {
        wake = Math.min(wake, ready);
        break;
      }
      this.emit(this.pendingEnds.shift() as EndFrame, now);
    }

    for (const [key, frame] of this.pendingUpdates) {
      const budgetReady = this.readyAt(this.updateLimit, now);
      const keyReady = (this.lastSentByKey.get(key) ?? 0) + this.coalesceMs;
      const ready = Math.max(budgetReady, keyReady);
      if (ready > now) {
        wake = Math.min(wake, ready);
        // Budget exhausted: nothing else can go either; only per-key gaps
        // let a later entry through.
        if (budgetReady > now) break;
        continue;
      }
      this.pendingUpdates.delete(key);
      this.emit(frame, now);
    }

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (wake !== Number.POSITIVE_INFINITY) {
      this.timer = setTimeout(
        () => {
          this.timer = null;
          this.flush();
        },
        Math.max(1, wake - now),
      );
    }
  }

  /** A key whose gap has elapsed delays nothing, exactly like one never sent. */
  private forgetElapsedGaps(now: number): void {
    for (const [key, sentAt] of this.lastSentByKey) {
      if (sentAt + this.coalesceMs <= now) this.lastSentByKey.delete(key);
    }
  }

  private emit(frame: StreamFrame, now: number): void {
    this.sentAt.push(now);
    if (frame.type === "update") {
      this.lastSentByKey.set(this.key(frame.channelId, frame.kind), now);
    }
    this.send(frame);
  }
}
