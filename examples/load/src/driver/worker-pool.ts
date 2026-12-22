import { Worker } from "node:worker_threads";
import type { LedgerBatch } from "../accounting/ledger";
import type {
  CommandName,
  Commands,
  WorkerData,
  WorkerMessage,
} from "./protocol";

interface Pending {
  resolve: (reply: unknown) => void;
  reject: (error: Error) => void;
}

/** The parent's handle on the driver workers; any worker failure fails every pending command. */
export class WorkerPool {
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private failure: Error | undefined;
  private terminating = false;

  private constructor(
    private readonly workers: Worker[],
    onLedger: (worker: number, batch: LedgerBatch, through: number) => void,
  ) {
    for (const [index, worker] of workers.entries()) {
      worker.on("message", (message: WorkerMessage) => {
        if (message.kind === "ledger")
          return onLedger(index, message.batch, message.through);
        const waiting = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.kind === "reply") waiting?.resolve(message.reply);
        else waiting?.reject(new Error(`Worker failed: ${message.error}`));
      });
      worker.on("error", (error) => this.fail(error));
      worker.on("exit", (code) => {
        if (code !== 0 && !this.terminating)
          this.fail(new Error(`Worker exited with ${code}`));
      });
    }
  }

  static start(
    data: readonly WorkerData[],
    onLedger: (worker: number, batch: LedgerBatch, through: number) => void,
  ): WorkerPool {
    const entry = new URL("./worker-entry.mjs", import.meta.url);
    return new WorkerPool(
      data.map((workerData) => new Worker(entry, { workerData })),
      onLedger,
    );
  }

  get size(): number {
    return this.workers.length;
  }

  /** Sends `name` to every worker (the request may differ per worker) and waits for all replies. */
  all<K extends CommandName>(
    name: K,
    request:
      | Commands[K]["request"]
      | ((worker: number) => Commands[K]["request"]),
  ): Promise<Array<Commands[K]["reply"]>> {
    if (this.failure) return Promise.reject(this.failure);
    return Promise.all(
      this.workers.map((worker, index) => {
        const id = this.nextId++;
        const payload =
          typeof request === "function" ? request(index) : request;
        return new Promise<Commands[K]["reply"]>((resolve, reject) => {
          this.pending.set(id, {
            resolve: (reply) => resolve(reply as Commands[K]["reply"]),
            reject,
          });
          worker.postMessage({ id, name, request: payload });
        });
      }),
    );
  }

  async terminate(): Promise<void> {
    this.terminating = true;
    await Promise.all(this.workers.map((worker) => worker.terminate()));
  }

  private fail(error: Error): void {
    this.failure = error;
    for (const waiting of this.pending.values()) waiting.reject(error);
    this.pending.clear();
  }
}
