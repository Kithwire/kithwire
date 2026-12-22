import type { StreamKind } from "@kithwire/chat-core";
import type { Cohort } from "../plan";

export type TrafficKind = "message" | "stream";
export type SendOutcome = "acked" | "rejected" | "timeout" | "sent";

export interface StreamIdentity {
  channelId: string;
  senderId: string;
  streamId: string;
}

type Traffic =
  | { kind: "message" }
  | (StreamIdentity & { kind: "stream"; streamKind: StreamKind; seq: number });

export type SentRecord = Traffic & {
  key: string;
  channelId: string;
  senderId: string;
  sentAt: number;
  outcome: SendOutcome;
  cohort: Cohort;
  code?: number;
};

export type DeliveryRecord = Traffic & {
  key: string;
  channelId: string;
  recipientId: string;
  sentAt: number;
  via: "live" | "sync";
};

export interface StreamCompletion extends StreamIdentity {
  at: number;
}

export interface ConnectivityRecord {
  userId: string;
  online: boolean;
  at: number;
}

export interface LedgerBatch {
  sent: SentRecord[];
  deliveries: DeliveryRecord[];
  connectivity: ConnectivityRecord[];
  streamCompletions: StreamCompletion[];
}

export type RecipientsOf = (
  channelId: string,
  senderId: string,
) => ReadonlySet<string>;

export const isAccepted = (outcome: SendOutcome) =>
  outcome === "acked" || outcome === "sent";
