import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { printServiceLogs, startService } from "./ci-processes.mjs";
import { setupRustfs } from "./rustfs-client.mjs";
import { readEnvironment, rustfsConfig } from "./rustfs-config.mjs";

const environment = readEnvironment();
const config = rustfsConfig(environment);
const directory = environment.RUNNER_TEMP || tmpdir();
const logPath = join(directory, "kithwire-rustfs.log");
const endpoint = new URL(config.endpoint);
const port = Number(
  endpoint.port || (endpoint.protocol === "https:" ? 443 : 80),
);
let service;
try {
  mkdirSync(join(directory, "kithwire-rustfs-data"), { recursive: true });
  service = await startService(
    process.argv[2],
    [join(directory, "kithwire-rustfs-data"), "--address", `127.0.0.1:${port}`],
    logPath,
    {
      ...environment,
      RUSTFS_ACCESS_KEY: config.accessKeyId,
      RUSTFS_SECRET_KEY: config.secretAccessKey,
      RUSTFS_CONSOLE_ENABLE: "false",
      RUSTFS_CORS_ALLOWED_ORIGINS: "*",
    },
  );
  await setupRustfs(environment, service.isAlive);
  service.release();
} catch (error) {
  console.error(
    `RustFS initialization failed: ${error.name} ${error.$metadata?.httpStatusCode ?? ""} ${error.message}`,
  );
  printServiceLogs([logPath], [config.accessKeyId, config.secretAccessKey]);
  service?.stop();
  process.exitCode = 1;
}
