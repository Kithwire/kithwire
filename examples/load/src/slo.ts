export const SLO_NAMES = [
  "ack",
  "delivery",
  "connect",
  "lost",
  "duplicates",
  "errorRate",
  "drift",
] as const;
export type SloName = (typeof SLO_NAMES)[number];
export type SloThresholds = Record<SloName, number>;
export type Observed = Partial<Record<SloName, number>>;

/** The plan's SLOs at target load. */
export const DEFAULT_SLOS: SloThresholds = {
  ack: 250,
  delivery: 500,
  connect: 1000,
  lost: 0,
  duplicates: 0,
  errorRate: 0.001,
  drift: 0.1,
};

const DESCRIPTIONS: Record<SloName, string> = {
  ack: "ack p99 (ms) <",
  delivery: "delivery p99 (ms) <",
  connect: "connect p99 (ms) <",
  lost: "lost deliveries + Stream reorders ≤",
  duplicates: "duplicated messages ≤",
  errorRate: "error rate excl. 4029 <",
  drift: "soak drift (fraction) ≤",
};

const STRICT: ReadonlySet<SloName> = new Set([
  "ack",
  "delivery",
  "connect",
  "errorRate",
]);

export interface SloResult {
  name: SloName;
  description: string;
  threshold: number;
  actual: number | undefined;
  passed: boolean;
}

/** Parses `ack=300,delivery=600,errorRate=0.01`; omitted names keep the defaults. */
export function parseSlos(text: string | undefined): SloThresholds {
  const slos = { ...DEFAULT_SLOS };
  if (!text) return slos;
  for (const pair of text.split(",")) {
    const [name, raw] = pair.split("=");
    const value = Number(raw);
    if (!SLO_NAMES.includes(name as SloName) || !Number.isFinite(value))
      throw new Error(
        `Invalid --slo entry "${pair}"; expected ${SLO_NAMES.join("|")}=<number>`,
      );
    slos[name as SloName] = value;
  }
  return slos;
}

/** A scenario's SLOs; one that applies but has no data fails, so a silent run never passes. */
export function evaluateSlos(
  observed: Observed,
  thresholds: SloThresholds,
  applicable: readonly SloName[],
): SloResult[] {
  return applicable.map((name) => {
    const actual = observed[name];
    const threshold = thresholds[name];
    const passed =
      actual !== undefined &&
      (STRICT.has(name) ? actual < threshold : Math.abs(actual) <= threshold);
    return {
      name,
      description: `${DESCRIPTIONS[name]} ${threshold}`,
      threshold,
      actual,
      passed,
    };
  });
}
