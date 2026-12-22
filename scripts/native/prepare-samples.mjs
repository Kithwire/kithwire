import {
  NATIVE_SAMPLE_SEEDS,
  NATIVE_TEST_SEED,
  readSeedOutput,
  writeNativeSeeds,
} from "./fixture-seed.mjs";

writeNativeSeeds(readSeedOutput(), [...NATIVE_SAMPLE_SEEDS, NATIVE_TEST_SEED]);
console.log("Prepared local native sample credentials (gitignored).");
