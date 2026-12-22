import type { ServerFrame, StreamKind } from "@kithwire/chat-core";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { StreamWriteQueue } from "../src/ws/stream-write-queue";

type Update = Extract<ServerFrame, { type: "stream.updated" }>;
const snapshot = (
  text: string,
  kind: StreamKind = "text",
  stream = "one",
  sender = "agent",
  channel = "channel",
): Update => ({
  type: "stream.updated",
  channel_id: channel,
  stream_id: stream,
  sender_id: sender,
  kind,
  text,
});
const ending = (frame: Update): ServerFrame => ({
  type: "stream.ended",
  channel_id: frame.channel_id,
  stream_id: frame.stream_id,
  sender_id: frame.sender_id,
  status: "cancelled",
});
const other = (id: number): ServerFrame => ({
  type: "message.ack",
  ref: String(id),
  id: id + 1,
  channel_id: "channel",
  client_msg_id: String(id),
  created_at: "2026-10-07T00:00:00Z",
});
const drain = (queue: StreamWriteQueue<ServerFrame>) => {
  const result: ServerFrame[] = [];
  while (queue.size) result.push(queue.shift()!);
  return result;
};

interface Operation {
  action: string;
  stream: number;
  kind: StreamKind;
  count: number;
}

const key = (frame: Update) => `${frame.stream_id}:${frame.kind}`;

class QueueModel {
  private readonly queue = new StreamWriteQueue<ServerFrame>(() => {});
  private readonly pending: ServerFrame[] = [];
  private readonly delivered: ServerFrame[] = [];
  private readonly others: ServerFrame[] = [];
  private readonly ended = new Set<string>();
  private readonly latest = new Map<string, Update>();
  private readonly seen = new Map<string, Update>();
  private readonly seenEnds = new Set<string>();

  private take() {
    const actual = this.queue.shift();
    expect(actual).toEqual(this.pending.shift());
    if (!actual) return;
    this.delivered.push(actual);
    if (actual.type === "stream.updated") {
      expect(this.seenEnds.has(actual.stream_id)).toBe(false);
      this.seen.set(key(actual), actual);
    } else if (actual.type === "stream.ended")
      this.seenEnds.add(actual.stream_id);
  }

  private frame(op: Operation, index: number): ServerFrame | undefined {
    if (op.action === "other") {
      const frame = other(index);
      this.others.push(frame);
      return frame;
    }
    const id = String(op.stream);
    if (this.ended.has(id)) return undefined;
    const update = snapshot(String(index), op.kind, id);
    if (op.action === "end") {
      this.ended.add(id);
      return ending(update);
    }
    this.latest.set(key(update), update);
    return update;
  }

  private enqueue(frame: ServerFrame) {
    const prior =
      frame.type === "stream.updated"
        ? this.pending.findIndex(
            (old) => old.type === "stream.updated" && key(old) === key(frame),
          )
        : -1;
    if (prior < 0) this.pending.push(frame);
    else this.pending[prior] = frame;
    this.queue.enqueue(frame, frame);
  }

  step(op: Operation, index: number) {
    if (op.action === "drain") {
      for (let n = 0; n < op.count; n++) this.take();
    } else {
      const frame = this.frame(op, index);
      if (frame) this.enqueue(frame);
    }
    expect(this.queue.size).toBe(this.pending.length);
    if (this.pending.length === 0) expect(this.seen).toEqual(this.latest);
  }

  finish() {
    while (this.pending.length) this.take();
    expect(this.queue.size).toBe(0);
    expect(
      this.delivered.filter((frame) => frame.type === "message.ack"),
    ).toEqual(this.others);
    expect(this.seen).toEqual(this.latest);
    expect(this.seenEnds).toEqual(this.ended);
  }
}

describe("Stream write queue", () => {
  it.each<StreamKind>(["text", "reasoning", "activity"])(
    "replaces %s in place, retaining other frames and the final snapshot before end",
    (kind) => {
      const coalesced: StreamKind[] = [];
      const queue = new StreamWriteQueue<ServerFrame>((kind) =>
        coalesced.push(kind),
      );
      const newest = snapshot("new", kind);
      for (const frame of [
        snapshot("old", kind),
        other(1),
        newest,
        ending(newest),
        other(2),
      ])
        queue.enqueue(frame, frame);
      expect(drain(queue)).toEqual([
        newest,
        other(1),
        ending(newest),
        other(2),
      ]);
      expect(coalesced).toEqual([kind]);
    },
  );

  it("separates channels, streams, senders and Kinds and removes drained indices", () => {
    const queue = new StreamWriteQueue<ServerFrame>(() => {});
    const frames = [
      snapshot("1"),
      snapshot("2", "activity"),
      snapshot("3", "text", "two"),
      snapshot("4", "text", "one", "another"),
      snapshot("5", "text", "one", "agent", "elsewhere"),
    ];
    for (const frame of frames) queue.enqueue(frame, frame);
    expect(drain(queue)).toEqual(frames);
    queue.enqueue(frames[0]!, frames[0]);
    expect(drain(queue)).toEqual([frames[0]]);
  });

  it("does not replace across an end barrier when an id is reused", () => {
    const queue = new StreamWriteQueue<ServerFrame>(() => {});
    const before = snapshot("before");
    const after = snapshot("after");
    for (const frame of [before, ending(before), after])
      queue.enqueue(frame, frame);
    expect(drain(queue)).toEqual([before, ending(before), after]);
  });

  it(
    "matches a reference model under interleaved enqueue and partial drains",
    () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.record({
              action: fc.constantFrom("update", "other", "end", "drain"),
              stream: fc.integer({ min: 0, max: 5 }),
              kind: fc.constantFrom<StreamKind>(
                "text",
                "reasoning",
                "activity",
              ),
              count: fc.integer({ min: 1, max: 5 }),
            }),
            { maxLength: 200 },
          ),
          (operations) => {
            const model = new QueueModel();
            operations.forEach((op, index) => model.step(op, index));
            model.finish();
          },
        ),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );
});
