import { describe, expect, it } from "vitest";
import { Ledger } from "../accounting/ledger";
import { LedgerBuffer } from "../driver/context";
import { receivedSnapshot, sentSnapshot } from "./helpers/streams";

const complete = (l: Ledger, at = 1600) => {
  const buffer = new LedgerBuffer();
  buffer.completeStream({
    channelId: "c1",
    senderId: "alice",
    streamId: "s1",
    at,
  });
  l.record(buffer.drain());
};

describe("Stream recipient connectivity", () => {
  it.each([900, 1001, 1200])(
    "counts a miss as undeliverable after going offline at %i",
    (at) => {
      const l = new Ledger(() => new Set(["bob"]));
      l.recordSent(sentSnapshot(1));
      l.recordConnectivity({ userId: "bob", online: false, at });
      l.recordConnectivity({ userId: "bob", online: true, at: 1500 });
      complete(l);
      l.settle(2000);
      expect(l.totals().deliveries.stream).toMatchObject({
        expected: 1,
        lost: 0,
        undeliverable: 1,
      });
      expect(l.totals().lostSamples).toEqual([]);
    },
  );

  it("judges a miss as lost when connected throughout, even after an earlier disconnect", () => {
    const l = new Ledger(() => new Set(["bob"]));
    l.recordConnectivity({ userId: "bob", online: false, at: 500 });
    l.recordConnectivity({ userId: "bob", online: true, at: 900 });
    l.recordSent(sentSnapshot(1));
    complete(l);
    l.settle(2000);
    expect(l.totals().deliveries.stream).toMatchObject({
      lost: 1,
      undeliverable: 0,
    });
  });

  it("delivers a later final after reconnect and coalesces the missed intermediates", () => {
    const l = new Ledger(() => new Set(["bob"]));
    l.recordConnectivity({ userId: "bob", online: false, at: 900 });
    l.recordSent(sentSnapshot(1));
    l.recordConnectivity({ userId: "bob", online: true, at: 1100 });
    l.recordSent(sentSnapshot(2, { sentAt: 1200 }));
    l.recordDelivery(receivedSnapshot(2, "bob", { sentAt: 1200 }));
    l.settleAll();
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 2,
      delivered: 1,
      coalesced: 1,
      lost: 0,
      undeliverable: 0,
    });
  });

  it("retains disconnect history across watermarks while the Stream is active", () => {
    const l = new Ledger(() => new Set(["bob"]));
    l.recordSent(sentSnapshot(1));
    l.recordConnectivity({ userId: "bob", online: false, at: 1200 });
    l.recordConnectivity({ userId: "bob", online: true, at: 1500 });
    l.settle(2000);
    l.settle(3000);
    complete(l, 3500);
    l.settle(4000);
    expect(l.totals().deliveries.stream).toMatchObject({
      lost: 0,
      undeliverable: 1,
    });
    l.recordSent(sentSnapshot(1, { streamId: "s2", sentAt: 5000 }));
    l.settleAll();
    expect(l.totals().deliveries.stream).toMatchObject({
      expected: 2,
      lost: 1,
      undeliverable: 1,
    });
  });
});
