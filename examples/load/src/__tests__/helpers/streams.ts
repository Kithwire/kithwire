import type { DeliveryRecord, SentRecord } from "../../accounting/records";
import { type DriverContext, LedgerBuffer } from "../../driver/context";
import { Stats } from "../../driver/stats";

export type SentSnapshot = Extract<SentRecord, { kind: "stream" }>;
export type ReceivedSnapshot = Extract<DeliveryRecord, { kind: "stream" }>;

export const sentSnapshot = (
  seq: number,
  overrides: Partial<SentSnapshot> = {},
): SentSnapshot => ({
  key: `s1:${seq}`,
  kind: "stream",
  channelId: "c1",
  senderId: "alice",
  streamId: "s1",
  streamKind: "text",
  seq,
  sentAt: 1000 + seq,
  outcome: "sent",
  cohort: "normal",
  ...overrides,
});

export const receivedSnapshot = (
  seq: number,
  recipientId = "bob",
  overrides: Partial<ReceivedSnapshot> = {},
): ReceivedSnapshot => ({
  ...sentSnapshot(seq),
  recipientId,
  via: "live",
  ...overrides,
});

export const driverContext = (): DriverContext => ({
  config: {
    wsUrl: "ws://localhost:3305/ws",
    httpUrl: "http://localhost:3305",
    runId: "test-run",
    ackTimeoutMs: 1000,
    connectTimeoutMs: 1000,
    contentBytes: 64,
    syncTimeoutMs: 1000,
    recoveryTimeoutMs: 1000,
  },
  stats: new Stats(() => 2000),
  ledger: new LedgerBuffer(),
  now: () => 2000,
  floorId: 0,
});
