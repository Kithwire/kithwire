import type { ClientFrame, StreamKind } from "@kithwire/chat-core";
import { Effect } from "effect";

type OrderedFrame = Extract<
  ClientFrame,
  {
    type: "typing.start" | "typing.stop" | "stream.update" | "stream.end";
  }
>;

interface Waiting {
  readonly frame: OrderedFrame;
  readonly resume: (effect: Effect.Effect<boolean>) => void;
}

const snapshotKey = (frame: Extract<OrderedFrame, { type: "stream.update" }>) =>
  JSON.stringify([frame.channel_id, frame.stream_id, frame.kind]);

export const isOrderedFrame = (frame: ClientFrame): frame is OrderedFrame =>
  frame.type === "typing.start" ||
  frame.type === "typing.stop" ||
  frame.type === "stream.update" ||
  frame.type === "stream.end";

// Waiting work owns its original position. Superseding it releases its frame
// slot immediately (connection-record.ts), so obsolete snapshots cannot
// stop the reader before it reaches the newest one. Started work is immutable.
export class OrderedFrames {
  private readonly waiting = new Set<Waiting>();
  private readonly snapshots = new Map<string, Waiting>();
  private active: Waiting | undefined;

  constructor(private readonly coalesced: (kind: StreamKind) => void) {}

  run<E, R>(frame: OrderedFrame, handled: Effect.Effect<void, E, R>) {
    return Effect.suspend(() => {
      let entry: Waiting | undefined;
      return Effect.callback<boolean>((resume) => {
        entry = { frame, resume };
        this.enqueue(entry);
      }).pipe(
        Effect.flatMap((run) => (run ? handled : Effect.void)),
        Effect.ensuring(
          Effect.sync(() => {
            if (entry) this.finish(entry);
          }),
        ),
      );
    });
  }

  private forget(entry: Waiting) {
    this.waiting.delete(entry);
    if (entry.frame.type !== "stream.update") return;
    const key = snapshotKey(entry.frame);
    if (this.snapshots.get(key) === entry) this.snapshots.delete(key);
  }

  private enqueue(entry: Waiting) {
    const { frame } = entry;
    if (frame.type === "stream.update") {
      const key = snapshotKey(frame);
      const older = this.snapshots.get(key);
      if (older) {
        this.forget(older);
        this.coalesced(frame.kind);
        older.resume(Effect.succeed(false));
      }
      this.snapshots.set(key, entry);
    } else if (frame.type === "stream.end") {
      // An end seals all Kinds. A later update cannot erase a snapshot on
      // the other side of this barrier, even if a sender reuses its id.
      for (const [key, older] of this.snapshots) {
        if (
          older.frame.channel_id === frame.channel_id &&
          "stream_id" in older.frame &&
          older.frame.stream_id === frame.stream_id
        )
          this.snapshots.delete(key);
      }
    }
    this.waiting.add(entry);
    this.startNext();
  }

  private startNext() {
    if (this.active) return;
    const next = this.waiting.values().next().value;
    if (!next) return;
    this.forget(next);
    this.active = next;
    next.resume(Effect.succeed(true));
  }

  private finish(entry: Waiting) {
    this.forget(entry);
    if (this.active === entry) this.active = undefined;
    this.startNext();
  }
}
