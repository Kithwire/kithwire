import { describe, expect, it } from "vitest";
import { Ledger } from "../accounting/ledger";
import { WorkerLedger } from "../accounting/worker-ledger";
import { LedgerBuffer } from "../driver/context";
import { receivedSnapshot, sentSnapshot } from "./helpers/streams";

const orders = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

describe("worker settlement", () => {
  it.each(orders)(
    "waits for connectivity and deliveries in batch order %i/%i/%i",
    (...order) => {
      const ledger = new Ledger(() => new Set(["bob", "carol"]));
      const workers = new WorkerLedger(ledger, 3, 100);
      const batches = [
        new LedgerBuffer(),
        new LedgerBuffer(),
        new LedgerBuffer(),
      ];
      batches[0]!.addSent(sentSnapshot(1));
      batches[0]!.completeStream({ ...sentSnapshot(1), at: 1500 });
      batches[1]!.addConnectivity({ userId: "bob", at: 1200, online: false });
      batches[1]!.addConnectivity({ userId: "bob", at: 1400, online: true });
      batches[2]!.addDelivery(receivedSnapshot(1, "carol"));
      for (const index of order.slice(0, 2))
        workers.record(index, batches[index]!.drain(), 2000);
      expect(ledger.totals().deliveries.stream.expected).toBe(0);
      const last = order[2]!;
      workers.record(last, batches[last]!.drain(), 2000);
      expect(ledger.totals().deliveries.stream).toMatchObject({
        expected: 2,
        delivered: 1,
        undeliverable: 1,
        lost: 0,
      });
      ledger.settleAll();
      expect(ledger.totals().deliveries.stream.expected).toBe(2);
    },
  );

  it("ignores a disconnect beyond the agreed judgment time", () => {
    const ledger = new Ledger(() => new Set(["bob"]));
    const workers = new WorkerLedger(ledger, 2, 100);
    const sender = new LedgerBuffer();
    sender.addSent(sentSnapshot(1));
    sender.completeStream({ ...sentSnapshot(1), at: 1500 });
    const recipient = new LedgerBuffer();
    recipient.addConnectivity({ userId: "bob", online: false, at: 2200 });
    workers.record(1, recipient.drain(), 2500);
    workers.record(0, sender.drain(), 2000);
    expect(ledger.totals().deliveries.stream).toMatchObject({
      lost: 1,
      undeliverable: 0,
    });
  });
});
