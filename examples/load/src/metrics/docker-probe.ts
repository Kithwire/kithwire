import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface ContainerSample {
  /** CPU in cores (docker's 100 % is one core). */
  cpuCores: number;
  memoryBytes: number;
}

const UNITS: Record<string, number> = {
  B: 1,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  kB: 1000,
  MB: 1000 ** 2,
  GB: 1000 ** 3,
};

export function parseBytes(text: string): number {
  const match = /^([\d.]+)\s*([A-Za-z]+)$/.exec(text.trim());
  const unit = match ? UNITS[match[2]!] : undefined;
  if (!match || unit === undefined)
    throw new Error(`Unreadable docker memory "${text}"`);
  return Number(match[1]) * unit;
}

/** Parses `docker stats --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'` lines. */
export function parseDockerStats(
  output: string,
): Record<string, ContainerSample> {
  const samples: Record<string, ContainerSample> = {};
  for (const line of output.split("\n")) {
    if (line.trim() === "") continue;
    const [name, cpu, memory] = line.split("\t");
    if (!name || !cpu || !memory)
      throw new Error(`Unreadable docker stats line "${line}"`);
    samples[name] = {
      cpuCores: Number(cpu.replace("%", "")) / 100,
      memoryBytes: parseBytes(memory.split("/")[0]!),
    };
  }
  return samples;
}

/** One `docker stats` sample of the named containers (it takes about two seconds). */
export async function dockerStats(
  containers: readonly string[],
): Promise<Record<string, ContainerSample>> {
  const { stdout } = await promisify(execFile)("docker", [
    "stats",
    "--no-stream",
    "--format",
    "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}",
    ...containers,
  ]);
  return parseDockerStats(stdout);
}
