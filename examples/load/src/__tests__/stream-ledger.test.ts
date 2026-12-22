import { describe, expect, it } from "vitest";
import { Ledger } from "../accounting/ledger";
import { diffTotals } from "../accounting/totals";
import { LedgerBuffer } from "../driver/context";
import { observe } from "../report/slo-inputs";
import { DEFAULT_SLOS, evaluateSlos } from "../slo";
import {
  driverContext,
  receivedSnapshot,
  sentSnapshot,
} from "./helpers/streams";

const ledger = () => new Ledger(() => new Set(["bob", "carol"]));
const send = (l: Ledger, sequences = [1, 2, 3]) => {
  for (const seq of sequences) l.recordSent(sentSnapshot(seq));
};
const deliver = (l: Ledger, sequences: number[], recipient = "bob") => {
  for (const seq of sequences)
    l.recordDelivery(receivedSnapshot(seq, recipient));
};
const complete = (l: Ledger, at: number) => {
  const buffer = new LedgerBuffer();
  buffer.completeStream({
    channelId: "c1",
    senderId: "alice",
    streamId: "s1",
    at,
  });
  l.record(buffer.drain());
};

describe("Stream accounting", () => {
  it("coalesces intermediate Stream snapshots without reporting loss", () => {
    const l = ledger();
    send(l);
    deliver(l, [3]);
    deliver(l, [3], "carol");
    expect(l.outstanding()).toBe(0);
    l.settleAll();
    expect(l.totals().deliveries.stream.lost).toBe(0);
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 6,
      delivered: 2,
      coalesced: 4,
      duplicates: 0,
      reordered: 0,
    });
    expect(
      evaluateSlos(
        observe(driverContext().stats, l.totals(), undefined),
        DEFAULT_SLOS,
        ["lost"],
      )[0]?.passed,
    ).toBe(true);
  });

  it("counts one lost final snapshot per recipient, even when all snapshots are missing", () => {
    const l = ledger();
    send(l);
    deliver(l, [1]);
    expect(l.outstanding()).toBe(1);
    l.settleAll();
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 6,
      delivered: 1,
      coalesced: 3,
      lost: 2,
      undeliverable: 0,
    });
    expect(l.totals().lostSamples).toEqual([
      { key: "s1:3", channelId: "c1", recipient: "bob" },
      { key: "s1:3", channelId: "c1", recipient: "carol" },
    ]);
  });

  it("detects older deliveries and duplicates independently and fails the ordering SLO", () => {
    const l = ledger();
    send(l);
    deliver(l, [3, 1, 1, 3]);
    deliver(l, [1, 2, 3], "carol");
    l.settleAll();
    expect(l.totals().deliveries.stream).toMatchObject({
      delivered: 5,
      coalesced: 1,
      lost: 0,
      reordered: 2,
      duplicates: 2,
    });
    const observed = observe(driverContext().stats, l.totals(), undefined);
    expect(observed).toMatchObject({ lost: 2, duplicates: 2 });
    expect(
      evaluateSlos(observed, DEFAULT_SLOS, ["lost", "duplicates"]).map(
        (slo) => slo.passed,
      ),
    ).toEqual([false, false]);
  });

  it("coalesces missing earlier snapshots when the newest snapshot is refused", () => {
    const l = ledger();
    send(l, [1, 2, 3, 4]);
    deliver(l, [3]);
    deliver(l, [1], "carol");
    for (const seq of [2, 4])
      l.recordSent(sentSnapshot(seq, { outcome: "rejected", code: 4029 }));
    l.settleAll();
    expect(l.totals().sends.normal).toMatchObject({
      sent: 4,
      accepted: 2,
      rejected: { "4029": 2 },
    });
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 4,
      delivered: 2,
      coalesced: 2,
      lost: 0,
    });
    expect(l.totals().lostSamples).toEqual([]);
  });

  it("still owes a later accepted snapshot after an intermediate refusal", () => {
    const l = ledger();
    send(l);
    l.recordSent(sentSnapshot(2, { outcome: "rejected", code: 4029 }));
    l.settleAll();
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 4,
      coalesced: 2,
      lost: 2,
    });
  });

  it("owes no snapshot when every send was refused", () => {
    const l = ledger();
    l.recordSent(sentSnapshot(1, { outcome: "rejected", code: 4000 }));
    expect(l.outstanding()).toBe(0);
    l.settleAll();
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 0,
      lost: 0,
      coalesced: 0,
    });
  });

  it.each([
    { channelId: "c2" },
    { streamId: "s2" },
    { streamKind: "reasoning" as const },
    { streamKind: "activity" as const },
    { senderId: "another-agent" },
  ])("keeps distinct Stream identities independent: %j", (other) => {
    const l = ledger();
    l.recordSent(sentSnapshot(1));
    l.recordSent(sentSnapshot(2, other));
    l.recordDelivery(receivedSnapshot(2, "bob", other));
    l.recordDelivery(receivedSnapshot(1));
    l.settleAll();
    expect(l.totals().deliveries.stream).toMatchObject({
      delivered: 2,
      lost: 2,
      coalesced: 0,
      reordered: 0,
    });
  });

  it("retains active Streams across watermarks and releases completed state exactly once", () => {
    const l = ledger();
    send(l);
    deliver(l, [3]);
    l.settle(2000);
    expect(l.totals().sends.normal.sent).toBe(0);
    l.recordSent(sentSnapshot(4, { sentAt: 2100 }));
    l.recordDelivery(receivedSnapshot(4, "bob", { sentAt: 2100 }));
    l.recordDelivery(receivedSnapshot(4, "carol", { sentAt: 2100 }));
    complete(l, 2200);
    l.settle(2200);
    expect(l.totals().sends.normal.sent).toBe(0);
    l.settle(2300);
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 8,
      delivered: 3,
      coalesced: 5,
      lost: 0,
    });
    const before = l.totals();
    deliver(l, [1]);
    l.settleAll();
    expect(diffTotals(l.totals(), before).deliveries.stream).toMatchObject({
      expected: 0,
      coalesced: 0,
      lost: 0,
      late: 1,
    });
    expect(l.outstanding()).toBe(0);
  });

  it("retains expectations when a sender worker first flushes after a watermark", () => {
    const l = ledger();
    l.settle(2000);
    send(l);
    complete(l, 1500);
    l.settle(2100);
    expect(l.totals().sends.normal.sent).toBe(3);
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 6,
      coalesced: 4,
      lost: 2,
    });
  });

  it("accepts a newer received sequence while retaining evidence of its missing send record", () => {
    const l = ledger();
    send(l);
    deliver(l, [4]);
    deliver(l, [3], "carol");
    expect(l.outstanding()).toBe(0);
    l.settleAll();
    expect(l.totals().deliveries.stream).toMatchObject({
      lost: 0,
      coalesced: 5,
      orphans: 1,
    });
  });
});
