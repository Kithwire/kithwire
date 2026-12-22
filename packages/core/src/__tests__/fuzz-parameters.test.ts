import { describe, expect, it } from "vitest";
import { FUZZ_FIXED_SEED, fuzzParameters, fuzzTimeout } from "../testing";

describe("fuzzParameters", () => {
  it("uses the fixed seed and the property's own budget by default", () => {
    expect(fuzzParameters(300, {})).toEqual({
      seed: FUZZ_FIXED_SEED,
      numRuns: 300,
    });
  });

  it("takes the run count and seed from the environment", () => {
    expect(fuzzParameters(300, { FUZZ_RUNS: "20000", FUZZ_SEED: "7" })).toEqual(
      { seed: 7, numRuns: 20000 },
    );
  });

  it("draws a seed for FUZZ_SEED=random", () => {
    const { seed } = fuzzParameters(1, { FUZZ_SEED: "random" });
    expect(Number.isSafeInteger(seed)).toBe(true);
  });

  it.each([{ FUZZ_RUNS: "0" }, { FUZZ_RUNS: "lots" }, { FUZZ_SEED: "1.5" }])(
    "refuses %o",
    (env) => {
      expect(() => fuzzParameters(1, env)).toThrow();
    },
  );
});

describe("fuzzTimeout", () => {
  it("keeps Vitest's default in PR runs and lifts it for long runs", () => {
    expect(fuzzTimeout({})).toBeUndefined();
    expect(fuzzTimeout({ FUZZ_RUNS: "20000" })).toBe(30 * 60_000);
  });
});
