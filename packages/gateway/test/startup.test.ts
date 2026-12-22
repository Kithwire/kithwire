import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  createFixturePool,
  DATABASE_URL,
  probeDatabase,
} from "./helpers/database";
import { startTestGateway } from "./helpers/gateway";

const FAILED_START_APPLICATION = "kithwire-failed-start-probe";

let pool: pg.Pool;

beforeAll(async () => {
  await probeDatabase();
  pool = createFixturePool();
});

afterAll(async () => {
  await pool?.end();
});

async function backendsOfFailedStart(): Promise<number> {
  const result = await pool.query(
    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1",
    [FAILED_START_APPLICATION],
  );
  return result.rows[0].n as number;
}

function databaseUrlNamedForFailedStart(): string {
  const url = new URL(DATABASE_URL);
  url.searchParams.set("application_name", FAILED_START_APPLICATION);
  return url.toString();
}

it("releases its database connections when the port is already taken", async () => {
  const holder = await startTestGateway();
  try {
    const takenPort = Number(new URL(holder.httpUrl).port);

    await expect(
      startTestGateway({
        port: takenPort,
        databaseUrl: databaseUrlNamedForFailedStart(),
      }),
    ).rejects.toThrow(/EADDRINUSE/);

    await expect.poll(backendsOfFailedStart, { timeout: 3000 }).toBe(0);
  } finally {
    await holder.stop();
  }
});
