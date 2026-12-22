/** The seed every PR run uses, so a failure reproduces on any machine. */
export const FUZZ_FIXED_SEED = 20261005;

/** fast-check `Parameters` for one property: where it starts and how far it goes. */
export interface FuzzParameters {
  seed: number;
  numRuns: number;
}

type FuzzEnv = Partial<Record<"FUZZ_RUNS" | "FUZZ_SEED", string>>;

function processEnv(): FuzzEnv {
  const host = globalThis as { process?: { env?: FuzzEnv } };
  return host.process?.env ?? {};
}

function runsFrom(value: string | undefined, defaultRuns: number): number {
  if (value === undefined || value === "") return defaultRuns;
  const runs = Number(value);
  if (!Number.isSafeInteger(runs) || runs < 1)
    throw new Error(`FUZZ_RUNS must be a positive integer, got "${value}"`);
  return runs;
}

function seedFrom(value: string | undefined): number {
  if (value === undefined || value === "") return FUZZ_FIXED_SEED;
  if (value === "random") return Math.floor(Math.random() * 0x7fffffff);
  const seed = Number(value);
  if (!Number.isSafeInteger(seed))
    throw new Error(`FUZZ_SEED must be an integer or "random", got "${value}"`);
  return seed;
}

/**
 * The budget of a property test. PR runs use FUZZ_FIXED_SEED and
 * `defaultRuns`; FUZZ_RUNS replaces the run count of every property and
 * FUZZ_SEED the seed (an integer, or "random"). Nightly:
 * `FUZZ_RUNS=20000 FUZZ_SEED=random pnpm test`. fast-check prints the seed
 * and the shrunk counterexample of a failure; rerun with that FUZZ_SEED.
 */
export function fuzzParameters(
  defaultRuns = 100,
  env: FuzzEnv = processEnv(),
): FuzzParameters {
  return {
    seed: seedFrom(env.FUZZ_SEED),
    numRuns: runsFrom(env.FUZZ_RUNS, defaultRuns),
  };
}

/**
 * The Vitest timeout for a property test: the default in PR runs, thirty
 * minutes once FUZZ_RUNS raises the budget. Pass it as `it`'s third argument.
 */
export function fuzzTimeout(env: FuzzEnv = processEnv()): number | undefined {
  return env.FUZZ_RUNS ? 30 * 60_000 : undefined;
}
