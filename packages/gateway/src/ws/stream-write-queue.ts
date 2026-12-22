import type { ServerFrame, StreamKind } from "@kithwire/chat-core";

type StreamFrame = Extract<
  ServerFrame,
  { type: "stream.updated" | "stream.ended" }
>;
interface Entry<T> {
  value: T;
  readonly key: string | undefined;
}

// Sender is part of a Stream's identity: two participants can use
// the same stream_id without replacing each other's snapshots.
const streamKey = (frame: StreamFrame) =>
  JSON.stringify([frame.channel_id, frame.sender_id, frame.stream_id]);

// Only used while TCP is backpressured. Replacing a snapshot preserves the
// older entry's position; every other frame stays in FIFO order. An end seals
// its preceding snapshots, which must be drained before the end itself.
export class StreamWriteQueue<T> {
  private readonly entries = new Set<Entry<T>>();
  private readonly snapshots = new Map<string, Entry<T>>();

  constructor(private readonly coalesced: (kind: StreamKind) => void) {}

  get size() {
    return this.entries.size;
  }

  enqueue(value: T, frame?: ServerFrame): T | undefined {
    let key: string | undefined;
    if (frame?.type === "stream.updated") {
      key = `${streamKey(frame)}:${frame.kind}`;
      const older = this.snapshots.get(key);
      if (older) {
        const superseded = older.value;
        older.value = value;
        this.coalesced(frame.kind);
        return superseded;
      }
    } else if (frame?.type === "stream.ended") {
      const prefix = `${streamKey(frame)}:`;
      for (const pending of this.snapshots.keys()) {
        if (pending.startsWith(prefix)) this.snapshots.delete(pending);
      }
    }
    const entry = { value, key };
    this.entries.add(entry);
    if (key) this.snapshots.set(key, entry);
    return undefined;
  }

  shift(): T | undefined {
    const entry = this.entries.values().next().value;
    if (!entry) return undefined;
    this.entries.delete(entry);
    if (entry.key && this.snapshots.get(entry.key) === entry)
      this.snapshots.delete(entry.key);
    return entry.value;
  }
}
