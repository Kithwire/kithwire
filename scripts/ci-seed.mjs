import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { printServiceLogs, startService } from "./ci-processes.mjs";
import { seedWithGateway } from "./ci-seed-process.mjs";
import { ciSecrets } from "./ci-secrets.mjs";
import { readEnvironment } from "./rustfs-config.mjs";
import { fetchReady, waitForReadiness } from "./service-readiness.mjs";

const environment = { ...readEnvironment(), NODE_ENV: "production" };
const directory = environment.RUNNER_TEMP || tmpdir();
const log = join(directory, "kithwire-services.log");
const gatewayUrl =
  environment.KITHWIRE_GATEWAY_URL ||
  environment.GATEWAY_URL ||
  "http://localhost:3100";
environment.KITHWIRE_GATEWAY_URL = gatewayUrl;
let gateway;
try {
  gateway = await startService(
    "pnpm",
    ["--filter", "@kithwire/gateway", "exec", "tsx", "src/index.ts"],
    log,
    environment,
  );
  await waitForReadiness({
    name: "Gateway before session seeding",
    isAlive: gateway.isAlive,
    probe: async (timeout) => {
      const response = await fetchReady(`${gatewayUrl}/health`, timeout);
      await response.arrayBuffer();
    },
  });
  await seedWithGateway(environment, gateway);
  if (!gateway.isAlive()) throw new Error("Gateway exited during seeding");
  writeFileSync(join(directory, "kithwire-gateway.pid"), `${gateway.pid}\n`, {
    mode: 0o600,
  });
  gateway.release();
} catch (error) {
  console.error(`Gateway session setup failed: ${error.message}`);
  printServiceLogs([log], ciSecrets(environment));
  gateway?.stop();
  process.exitCode = 1;
}
