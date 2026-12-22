import type { LedgerBatch } from "../accounting/ledger";
import type { ReaderPlan, SenderPlan, StreamerPlan } from "../plan";
import type { DriverConfig } from "./context";
import type { StatsSnapshot } from "./stats";

export interface WorkerUser {
  id: string;
  token: string;
  channels: string[];
}

export interface WorkerData {
  config: DriverConfig;
  users: WorkerUser[];
}

type Empty = Record<string, never>;

/** Parent → worker commands and their replies; every worker answers every command. */
export interface Commands {
  connect: { request: { spreadMs: number }; reply: { connected: string[] } };
  traffic: {
    request: {
      senders: SenderPlan[];
      streamers: StreamerPlan[];
      readers: ReaderPlan[];
      floorId: number;
    };
    reply: null;
  };
  /** Stops every schedule, then waits until each pending send is acked, rejected or timed out. */
  stop: { request: Empty; reply: null };
  /** Drops every socket at once; each starts recovering after a random wait within the spread. */
  recover: {
    request: { spreadMs: number };
    reply: { recovered: string[] };
  };
  /** Returns the worker's stats since the last collect and starts new ones. */
  collect: { request: Empty; reply: StatsSnapshot };
  close: { request: Empty; reply: null };
}
export type CommandName = keyof Commands;

export interface CommandMessage<K extends CommandName = CommandName> {
  id: number;
  name: K;
  request: Commands[K]["request"];
}

export type WorkerMessage =
  | { kind: "reply"; id: number; reply: unknown }
  | { kind: "failed"; id: number; error: string }
  | { kind: "ledger"; batch: LedgerBatch; through: number };
