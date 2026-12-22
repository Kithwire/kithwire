import { execFileSync } from "node:child_process";
import pg from "pg";
import type { Fixture } from "../fixture";

export interface Environment {
  gatewayUrl: string;
  gatewayCommit: string | undefined;
  harnessCommit: string | undefined;
  node: string;
  workers: number;
  fixture: Pick<Fixture, "applicationId" | "mode" | "shape" | "createdAt"> & {
    users: number;
    channels: number;
  };
  postgres: Record<string, string> | undefined;
}

const POSTGRES_SETTINGS = [
  "server_version",
  "max_connections",
  "shared_buffers",
  "work_mem",
  "effective_cache_size",
  "synchronous_commit",
  "max_wal_size",
];

/** The checkout's commit; undefined outside a git work tree. */
export function harnessCommit(): string | undefined {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

export async function postgresSettings(
  pgUrl: string,
): Promise<Record<string, string>> {
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  try {
    const settings = await client.query<{ name: string; setting: string }>(
      "SELECT name, setting FROM pg_settings WHERE name = ANY($1)",
      [POSTGRES_SETTINGS],
    );
    const statements = await client.query(
      "SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'",
    );
    return {
      ...Object.fromEntries(
        settings.rows.map((row) => [row.name, row.setting]),
      ),
      pg_stat_statements: statements.rowCount ? "installed" : "absent",
    };
  } finally {
    await client.end();
  }
}

export function fixtureSummary(fixture: Fixture): Environment["fixture"] {
  return {
    applicationId: fixture.applicationId,
    mode: fixture.mode,
    shape: fixture.shape,
    createdAt: fixture.createdAt,
    users: fixture.users.length,
    channels: fixture.channels.length,
  };
}
