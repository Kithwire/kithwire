import { describe, expect, it } from "vitest";
import {
  type DeliveryRecord,
  Ledger,
  type SentRecord,
} from "../accounting/ledger";
import { diffTotals } from "../accounting/totals";

const members = new Map([["c1", ["alice", "bob", "carol"]]]);
const ledger = () =>
  new Ledger((channelId, senderId) => {
    const recipients = new Set(members.get(channelId));
    recipients.delete(senderId);
    return recipients;
  });
const sent = (
  key: string,
  overrides: Partial<Extract<SentRecord, { kind: "message" }>> = {},
): SentRecord => ({
  key,
  kind: "message",
  channelId: "c1",
  senderId: "alice",
  sentAt: 1000,
  outcome: "acked",
  cohort: "normal",
  ...overrides,
});
const delivered = (
  key: string,
  recipientId: string,
  overrides: Partial<Extract<DeliveryRecord, { kind: "message" }>> = {},
): DeliveryRecord => ({
  key,
  kind: "message",
  channelId: "c1",
  recipientId,
  sentAt: 1000,
  via: "live",
  ...overrides,
});
const toBobAndCarol = (
  key: string,
  overrides: Partial<Extract<DeliveryRecord, { kind: "message" }>> = {},
) => [delivered(key, "bob", overrides), delivered(key, "carol", overrides)];

describe("Ledger", () => {
  it("counts a message delivered once to every recipient as complete", () => {
    const l = ledger();
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [sent("m1")],
      deliveries: toBobAndCarol("m1"),
    });
    l.settleAll();
    const totals = l.totals();
    expect(totals.deliveries.message).toMatchObject({
      expected: 2,
      delivered: 2,
      lost: 0,
      duplicates: 0,
    });
    expect(totals.sends.normal).toMatchObject({ sent: 1, accepted: 1 });
  });

  it("joins deliveries that arrive before their send record (other workers flush first)", () => {
    const l = ledger();
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [],
      deliveries: toBobAndCarol("m1"),
    });
    expect(l.outstanding()).toBe(1);
    l.recordSent(sent("m1"));
    expect(l.outstanding()).toBe(0);
    l.settleAll();
    expect(l.totals().deliveries.message.lost).toBe(0);
  });

  it("finds the recipient that never got an acked message", () => {
    const l = ledger();
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [sent("m1")],
      deliveries: [delivered("m1", "carol")],
    });
    expect(l.outstanding()).toBe(1);
    l.settleAll();
    const totals = l.totals();
    expect(totals.deliveries.message).toMatchObject({
      expected: 2,
      delivered: 1,
      lost: 1,
    });
    expect(totals.lostSamples).toEqual([
      { key: "m1", channelId: "c1", recipient: "bob" },
    ]);
  });

  it("counts every extra live copy as a duplicate, but not a sync replay of a live delivery", () => {
    const l = ledger();
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [sent("m1")],
      deliveries: [
        ...toBobAndCarol("m1"),
        delivered("m1", "bob"),
        delivered("m1", "bob"),
        delivered("m1", "carol", { via: "sync" }),
      ],
    });
    l.settleAll();
    expect(l.totals().deliveries.message).toMatchObject({
      delivered: 2,
      duplicates: 2,
      recoveredBySync: 0,
    });
  });

  it("counts a message only sync brought as recovered, not lost", () => {
    const l = ledger();
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [sent("m1")],
      deliveries: [
        delivered("m1", "bob"),
        delivered("m1", "carol", { via: "sync" }),
      ],
    });
    l.settleAll();
    expect(l.totals().deliveries.message).toMatchObject({
      delivered: 2,
      recoveredBySync: 1,
      lost: 0,
    });
  });

  it("expects nothing from rejected or timed out sends, by code and cohort", () => {
    const l = ledger();
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [
        sent("m1", { outcome: "rejected", code: 4029 }),
        sent("m2", { outcome: "timeout" }),
        sent("m3", { outcome: "rejected", code: 4029, cohort: "noisy" }),
      ],
      deliveries: [delivered("m2", "bob")],
    });
    l.settleAll();
    const totals = l.totals();
    expect(totals.sends.normal).toEqual({
      sent: 2,
      accepted: 0,
      rejected: { "4029": 1 },
      timedOut: 1,
    });
    expect(totals.sends.noisy.rejected).toEqual({ "4029": 1 });
    expect(totals.deliveries.message).toMatchObject({
      expected: 0,
      lost: 0,
      deliveredAfterFailure: 1,
    });
  });

  it("counts what a recipient without a socket misses as undeliverable, not lost, until it is back", () => {
    const l = ledger();
    const down = { userId: "bob", online: false, at: 900 };
    l.record({
      streamCompletions: [],
      connectivity: [down],
      sent: [sent("m1")],
      deliveries: [delivered("m1", "carol")],
    });
    l.settle(2000);
    l.recordConnectivity({ ...down, online: true, at: 2500 });
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [sent("m2", { sentAt: 3000 })],
      deliveries: [delivered("m2", "carol", { sentAt: 3000 })],
    });
    l.settleAll();
    expect(l.totals().deliveries.message).toMatchObject({
      expected: 4,
      delivered: 2,
      undeliverable: 1,
      lost: 1,
    });
    expect(l.totals().lostSamples.map((sample) => sample.key)).toEqual(["m2"]);
  });

  it("flags deliveries to non-recipients and deliveries nobody sent", () => {
    const l = ledger();
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [sent("m1")],
      deliveries: [
        ...toBobAndCarol("m1"),
        delivered("m1", "mallory"),
        delivered("ghost", "bob"),
      ],
    });
    l.settleAll();
    expect(l.totals().deliveries.message).toMatchObject({
      unexpectedRecipients: 1,
      orphans: 1,
    });
  });

  it("judges only entries older than the watermark and counts later copies as late", () => {
    const l = ledger();
    const later = { sentAt: 5000 };
    l.record({
      streamCompletions: [],
      connectivity: [],
      sent: [sent("old"), sent("new", later)],
      deliveries: [delivered("old", "carol"), ...toBobAndCarol("new", later)],
    });
    l.settle(2000);
    expect(l.totals().deliveries.message).toMatchObject({
      expected: 2,
      delivered: 1,
      lost: 1,
    });
    l.recordDelivery(delivered("old", "bob"));
    expect(l.totals().deliveries.message.late).toBe(1);
    const before = l.totals();
    l.settleAll();
    expect(diffTotals(l.totals(), before).deliveries.message).toMatchObject({
      expected: 2,
      delivered: 2,
      lost: 0,
      late: 0,
    });
  });
});
