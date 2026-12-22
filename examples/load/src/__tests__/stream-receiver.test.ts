import type { StreamUpdatedFrame } from "@kithwire/chat-core";
import { describe, expect, it } from "vitest";
import { Ledger } from "../accounting/ledger";
import { Receiver } from "../driver/receiver";
import { Stats } from "../driver/stats";
import {
  readStreamRef,
  readStreamTag,
  streamRef,
  streamText,
} from "../driver/tagging";
import { partition } from "../run/partition";
import { driverContext, sentSnapshot } from "./helpers/streams";

const frame = (seq: number): StreamUpdatedFrame => ({
  type: "stream.updated",
  channel_id: "c1",
  sender_id: "alice",
  stream_id: "s1",
  kind: "text",
  text: streamText("test-run", "s1", seq, 1000 + seq, "snapshot"),
});

const orders = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

describe("Stream receiver", () => {
  it.each(orders)("reconciles worker batches in order %j/%j/%j", (...order) => {
    const contexts = [driverContext(), driverContext(), driverContext()];
    const assigned = partition(
      ["alice", "bob", "carol"].map((id) => ({
        id,
        token: "test-token",
        role: "human" as const,
      })),
      new Map([
        ["alice", ["c1"]],
        ["bob", ["c1"]],
        ["carol", ["c1"]],
      ]),
      3,
      contexts[0]!.config,
    );
    const sender = contexts[assigned.owner.get("alice")!]!;
    for (const seq of [1, 2, 3, 4]) sender.ledger.addSent(sentSnapshot(seq));
    const ref = readStreamRef(streamRef(sentSnapshot(4)));
    expect(ref).toBeDefined();
    sender.ledger.addSent({
      ...sentSnapshot(4),
      ...ref,
      outcome: "rejected",
      code: 4029,
    });
    sender.ledger.completeStream({ ...sentSnapshot(4), at: 1500 });
    const bob = new Receiver("bob", contexts[assigned.owner.get("bob")!]!);
    const carol = new Receiver(
      "carol",
      contexts[assigned.owner.get("carol")!]!,
    );
    for (const seq of [3, 1, 1]) bob.stream(frame(seq));
    carol.stream(frame(2));
    const ledger = new Ledger(() => new Set(["bob", "carol"]));
    const stats = new Stats(() => 2000);
    for (const index of order) {
      ledger.record(contexts[index]!.ledger.drain());
      stats.merge(contexts[index]!.stats.snapshot());
    }
    ledger.settleAll();
    expect(ledger.totals().sends.normal).toEqual({
      sent: 4,
      accepted: 3,
      timedOut: 0,
      rejected: { "4029": 1 },
    });
    expect(ledger.totals().deliveries.stream).toMatchObject({
      expected: 6,
      delivered: 3,
      coalesced: 3,
      lost: 0,
      reordered: 2,
      duplicates: 1,
    });
    expect(stats.histogramCount("stream")).toBe(4);
    expect(stats.summary("stream")?.p99Ms).toBeGreaterThanOrEqual(997);
    expect(contexts.map((context) => context.ledger.empty)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it.each([
    "other|s1:1|1001|x",
    "test-run|s1:0|1001|x",
    "test-run|s1:NaN|1001|x",
    "test-run|s1:1|NaN|x",
  ])("ignores malformed or foreign tags: %s", (text) => {
    const context = driverContext();
    new Receiver("bob", context).stream({ ...frame(1), text });
    expect(context.ledger.empty).toBe(true);
    expect(context.stats.histogramCount("stream")).toBe(0);
    expect(readStreamTag("test-run", text)).toBeUndefined();
  });

  it("rejects a tag naming another Stream and invalid ref kinds", () => {
    const context = driverContext();
    new Receiver("bob", context).stream({ ...frame(1), stream_id: "s2" });
    expect(context.ledger.empty).toBe(true);
    expect(readStreamRef("s|s1:1|c1|1001|unknown")).toBeUndefined();
  });
});
