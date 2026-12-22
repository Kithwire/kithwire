import { fuzzTimeout } from "@kithwire/chat-core/testing";
import type pg from "pg";
import { afterAll, beforeAll, describe, it } from "vitest";
import { createFixturePool, resetDatabase } from "../helpers/database";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { FUZZ_GATEWAY_LIMITS, fuzzFrames } from "./frame-fuzzer";

let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  gateway = await startTestGateway(FUZZ_GATEWAY_LIMITS);
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

describe("the frame fuzzer", () => {
  it(
    "keeps every per-frame invariant on generated and mutated frames",
    () => fuzzFrames(gateway, pool, { prefix: "frames", defaultRuns: 200 }),
    fuzzTimeout() ?? 60_000,
  );
});
