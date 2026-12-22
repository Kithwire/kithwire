import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyClientReadiness } from "./ci-client-readiness.mjs";
import { printServiceLogs, runningProcess } from "./ci-processes.mjs";
import { ciSecrets } from "./ci-secrets.mjs";
import { readEnvironment } from "./rustfs-config.mjs";

// Runs after scripts/ci-seed.mjs, which started the gateway and seeded it.
const environment = readEnvironment();
const directory = environment.RUNNER_TEMP || tmpdir();
const gatewayLog = join(directory, "kithwire-services.log");
let seed;
let database;
try {
  seed = JSON.parse(
    readFileSync(
      environment.KITHWIRE_TEST_SEED || "examples/seed-output.json",
      "utf8",
    ),
  );
  const gateway = runningProcess(
    Number(
      readFileSync(join(directory, "kithwire-gateway.pid"), "utf8").trim(),
    ),
  );
  const { default: pg } = await import("pg");
  database = new pg.Pool({
    connectionString: environment.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 2_000,
    query_timeout: 2_000,
  });
  await verifyClientReadiness(seed, {
    gateway,
    probeStoredProfile: async () => {
      const result = await database.query(
        "SELECT nickname, profile_url FROM users WHERE application_id=$1 AND id=$2 AND status='active'",
        [seed.applicationId, seed.users[0].id],
      );
      if (!result.rows[0]?.nickname || !result.rows[0]?.profile_url)
        throw new Error("Seeded scoped user profile is incomplete");
    },
  });
  console.log(
    "Native gateway and seeded profiles are ready; authenticated database route passed.",
  );
} catch (error) {
  console.error(`Native services failed readiness: ${error.message}`);
  printServiceLogs([gatewayLog], ciSecrets(environment, seed));
  process.exitCode = 1;
} finally {
  await database?.end();
}
