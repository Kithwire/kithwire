import { Effect } from "effect";
import type { GatewayMetrics } from "../../src/observability/metrics";

// The current value of a metric without labels, as /metrics serves it.
export async function metricValue(
  httpUrl: string,
  name: string,
): Promise<number> {
  const metrics = await fetch(`${httpUrl}/metrics`).then((r) => r.text());
  const match = metrics.match(new RegExp(`^${name} (\\d+)`, "m"));
  if (!match) throw new Error(`No sample of ${name} in /metrics`);
  return Number(match[1]);
}

// The current value of a gauge without labels in `metrics`' own registry.
export const gaugeValue = (metrics: GatewayMetrics, name: string) =>
  Effect.promise(async () => {
    const gauge = metrics.registry.getSingleMetric(name);
    if (!gauge) throw new Error(`No metric ${name}`);
    return (await gauge.get()).values[0]?.value ?? 0;
  });

// Every sample of a labelled metric: its label text (`type="x",result="ok"`)
// to its value.
export async function labelledSamples(
  httpUrl: string,
  name: string,
): Promise<Map<string, number>> {
  const metrics = await fetch(`${httpUrl}/metrics`).then((r) => r.text());
  const samples = new Map<string, number>();
  for (const [, labels, value] of metrics.matchAll(
    new RegExp(`^${name}\\{(.*)\\} (\\d+)$`, "gm"),
  ))
    samples.set(labels!, Number(value));
  return samples;
}
