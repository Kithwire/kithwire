import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_FIXTURE_PATH } from "../fixture";
import { type Limits, parseLimits } from "../limits";
import { parseSlos, type SloThresholds } from "../slo";
import {
  nonNegativeNumber,
  positiveInt,
  positiveNumber,
  range,
} from "./values";

export const SCENARIOS = {
  S1: "connect-storm",
  S2: "steady",
  S3: "big-room",
  S4: "agent-streams",
  S5: "reconnect-storm",
  S6: "read-path",
  S7: "noisy-neighbor",
  S8: "capacity-ramp",
  S9: "soak",
} as const;
export type ScenarioId = keyof typeof SCENARIOS;

export interface RunOptions {
  scenario: ScenarioId;
  fixturePath: string;
  gatewayUrl: string | undefined;
  workers: number | undefined;
  maxUsers: number | undefined;
  durationMs: number;
  spreadMs: number;
  ratePerMin: number;
  agentRatePerMin: number;
  contentBytes: number;
  ackTimeoutMs: number;
  connectTimeoutMs: number;
  drainMs: number;
  syncTimeoutMs: number;
  recoveryTimeoutMs: number;
  limits: Limits;
  slos: SloThresholds;
  metricsIntervalMs: number;
  pgUrl: string | undefined;
  containers: string[];
  outDir: string;
  gatewayCommit: string | undefined;
  roomSenders: number;
  streams: {
    count: number | undefined;
    updatesPerSec: number;
    updatesPerStream: number;
    snapshotBytes: { min: number; max: number };
    gapMs: number;
  };
  dropAfterMs: number | undefined;
  reconnectSpreadMs: number;
  reads: { readers: number | undefined; requestsPerSec: number; pages: number };
  noisyFactor: number;
  ramp: {
    startRate: number;
    stepRate: number;
    stepMs: number;
    maxSteps: number;
  };
}

const DEFAULT_OUT = fileURLToPath(new URL("../../results", import.meta.url));
/** Kind `text` snapshots are capped at 5000 characters; the tag prefix needs the rest. */
const SNAPSHOT_MAX = 4900;

const optional = { type: "string" } as const;
const given = (fallback: string) =>
  ({ type: "string", default: fallback }) as const;

const OPTIONS = {
  fixture: given(DEFAULT_FIXTURE_PATH),
  gateway: optional,
  workers: optional,
  users: optional,
  duration: given("60"),
  spread: given("5"),
  rate: given("6"),
  "agent-rate": given("0"),
  "content-bytes": given("64"),
  "ack-timeout": given("10"),
  "connect-timeout": given("10"),
  drain: given("15"),
  "sync-timeout": given("30"),
  "recovery-timeout": given("120"),
  limits: optional,
  slo: optional,
  "metrics-interval": given("5"),
  "pg-url": optional,
  containers: optional,
  out: given(DEFAULT_OUT),
  "gateway-commit": optional,
  senders: given("1"),
  streams: optional,
  "stream-rate": given("8"),
  "stream-updates": given("20"),
  "snapshot-bytes": given("2048-4900"),
  "stream-gap": given("1000"),
  "drop-after": optional,
  "reconnect-spread": given("3"),
  readers: optional,
  "read-rate": given("1"),
  pages: given("3"),
  "noisy-factor": given("10"),
  "start-rate": given("2"),
  "step-rate": given("2"),
  "step-duration": given("30"),
  "max-steps": given("10"),
} as const;
type Values = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS }>
>["values"];

function scenarioOf(text: string | undefined): ScenarioId {
  const entry = Object.entries(SCENARIOS).find(
    ([id, name]) => id === text?.toUpperCase() || name === text,
  );
  if (!entry)
    throw new Error(
      `Unknown scenario "${text}"; one of ${Object.entries(SCENARIOS)
        .map(([id, name]) => `${id}|${name}`)
        .join(", ")}`,
    );
  return entry[0] as ScenarioId;
}

const seconds = (text: string | undefined, flag: string) =>
  positiveNumber(text, flag) * 1000;
const optionalInt = (text: string | undefined, flag: string) =>
  text === undefined ? undefined : positiveInt(text, flag);

function streamOptions(v: Values): RunOptions["streams"] {
  const snapshotBytes = range(v["snapshot-bytes"], "--snapshot-bytes");
  if (snapshotBytes.max > SNAPSHOT_MAX)
    throw new Error(`--snapshot-bytes must stay at or below ${SNAPSHOT_MAX}`);
  return {
    count: optionalInt(v.streams, "--streams"),
    updatesPerSec: positiveNumber(v["stream-rate"], "--stream-rate"),
    updatesPerStream: positiveInt(v["stream-updates"], "--stream-updates"),
    snapshotBytes,
    gapMs: nonNegativeNumber(v["stream-gap"], "--stream-gap"),
  };
}

function scenarioOptions(v: Values) {
  return {
    roomSenders: positiveInt(v.senders, "--senders"),
    streams: streamOptions(v),
    dropAfterMs:
      v["drop-after"] === undefined
        ? undefined
        : seconds(v["drop-after"], "--drop-after"),
    reconnectSpreadMs:
      nonNegativeNumber(v["reconnect-spread"], "--reconnect-spread") * 1000,
    reads: {
      readers: optionalInt(v.readers, "--readers"),
      requestsPerSec: positiveNumber(v["read-rate"], "--read-rate"),
      pages: positiveInt(v.pages, "--pages"),
    },
    noisyFactor: positiveNumber(v["noisy-factor"], "--noisy-factor"),
    ramp: {
      startRate: positiveNumber(v["start-rate"], "--start-rate"),
      stepRate: positiveNumber(v["step-rate"], "--step-rate"),
      stepMs: seconds(v["step-duration"], "--step-duration"),
      maxSteps: positiveInt(v["max-steps"], "--max-steps"),
    },
  };
}

function trafficOptions(v: Values) {
  return {
    durationMs: seconds(v.duration, "--duration"),
    spreadMs: nonNegativeNumber(v.spread, "--spread") * 1000,
    ratePerMin: positiveNumber(v.rate, "--rate"),
    agentRatePerMin: nonNegativeNumber(v["agent-rate"], "--agent-rate"),
    contentBytes: positiveInt(v["content-bytes"], "--content-bytes"),
    ackTimeoutMs: seconds(v["ack-timeout"], "--ack-timeout"),
    connectTimeoutMs: seconds(v["connect-timeout"], "--connect-timeout"),
    drainMs: seconds(v.drain, "--drain"),
    syncTimeoutMs: seconds(v["sync-timeout"], "--sync-timeout"),
    recoveryTimeoutMs: seconds(v["recovery-timeout"], "--recovery-timeout"),
  };
}

export function parseRunOptions(
  argv: string[],
  env: Readonly<Record<string, string | undefined>>,
): RunOptions {
  const { values: v, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
  });
  return {
    scenario: scenarioOf(positionals[0]),
    fixturePath: v.fixture,
    gatewayUrl: v.gateway,
    workers: optionalInt(v.workers, "--workers"),
    maxUsers: optionalInt(v.users, "--users"),
    limits: parseLimits(v.limits, env),
    slos: parseSlos(v.slo),
    metricsIntervalMs: seconds(v["metrics-interval"], "--metrics-interval"),
    pgUrl: v["pg-url"],
    containers: v.containers ? v.containers.split(",") : [],
    outDir: v.out,
    gatewayCommit: v["gateway-commit"],
    ...trafficOptions(v),
    ...scenarioOptions(v),
  };
}
