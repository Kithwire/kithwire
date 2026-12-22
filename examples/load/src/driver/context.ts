import type { StreamCompletion } from "../accounting/records";
import type {
  ConnectivityRecord,
  DeliveryRecord,
  LedgerBatch,
  SentRecord,
} from "../accounting/ledger";
import type { Stats } from "./stats";

export interface DriverConfig {
  wsUrl: string;
  httpUrl: string;
  runId: string;
  ackTimeoutMs: number;
  connectTimeoutMs: number;
  contentBytes: number;
  syncTimeoutMs: number;
  /** How long a user keeps retrying to reconnect after losing its socket. */
  recoveryTimeoutMs: number;
}

/** Ledger records collected in a worker until the next flush to the parent. */
export class LedgerBuffer {
  private sent: SentRecord[] = [];
  private streamCompletions: StreamCompletion[] = [];
  private deliveries: DeliveryRecord[] = [];
  private connectivity: ConnectivityRecord[] = [];

  addSent(record: SentRecord): void {
    this.sent.push(record);
  }

  addDelivery(record: DeliveryRecord): void {
    this.deliveries.push(record);
  }

  addConnectivity(record: ConnectivityRecord): void {
    this.connectivity.push(record);
  }

  completeStream(record: StreamCompletion): void {
    this.streamCompletions.push(record);
  }

  drain(): LedgerBatch {
    const batch = {
      sent: this.sent,
      streamCompletions: this.streamCompletions,
      deliveries: this.deliveries,
      connectivity: this.connectivity,
    };
    this.sent = [];
    this.streamCompletions = [];
    this.deliveries = [];
    this.connectivity = [];
    return batch;
  }

  get empty(): boolean {
    return (
      this.sent.length +
        this.deliveries.length +
        this.connectivity.length +
        this.streamCompletions.length ===
      0
    );
  }
}

export interface DriverContext {
  config: DriverConfig;
  stats: Stats;
  ledger: LedgerBuffer;
  now: () => number;
  /** The id every message of this run is above, so a sync never replays older history (run/probe.ts). */
  floorId: number;
}
