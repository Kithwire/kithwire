import type { Ledger } from "./ledger";
import type { LedgerBatch } from "./records";

// Each worker flushes all records before publishing its clock. The slowest
// clock bounds judgment, including connectivity from a different sender worker.
export class WorkerLedger {
  private readonly flushedThrough: number[];

  constructor(
    private readonly ledger: Ledger,
    workers: number,
    private readonly settleAfterMs: number,
  ) {
    this.flushedThrough = Array(workers).fill(Number.NEGATIVE_INFINITY);
  }

  record(worker: number, batch: LedgerBatch, through: number): void {
    this.ledger.record(batch);
    this.flushedThrough[worker] = through;
    const judgedAt = Math.min(...this.flushedThrough);
    this.ledger.settle(judgedAt - this.settleAfterMs, judgedAt);
  }
}
