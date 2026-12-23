import { configDefaults, defineConfig } from "vitest/config";

// The long fuzz suites (chaos, raw framing, the stateful model, handshakes)
// run nightly, or when FUZZ_NIGHTLY=1; `pnpm test` keeps the short ones.
const NIGHTLY_SUITES = "test/fuzz/**/*.nightly.fuzz.test.ts";

// Pure unit, property and model suites that never touch Postgres or RustFS.
// They run in parallel via `pnpm --filter @kithwire/gateway test:unit`.
const UNIT_SUITES = [
  "test/admin-access.properties.test.ts",
  "test/auth-primitives.test.ts",
  "test/auth.properties.test.ts",
  "test/authorization-generations.test.ts",
  "test/bounded-warning.test.ts",
  "test/client-address.properties.test.ts",
  "test/client-address.test.ts",
  "test/committed-secrets.test.ts",
  "test/config.test.ts",
  "test/connection-admission.test.ts",
  "test/connection-revocation-index.test.ts",
  "test/console-origin.test.ts",
  "test/deadline-heap.model.test.ts",
  "test/frame-decoder.properties.test.ts",
  "test/frame-dispatcher-authorization.test.ts",
  "test/generation-cache.properties.test.ts",
  "test/generation-cache.test.ts",
  "test/heartbeat-slicing.test.ts",
  "test/heartbeat-sockets.test.ts",
  "test/idle.test.ts",
  "test/key-generations.test.ts",
  "test/listener-feeds.test.ts",
  "test/listener-probe.test.ts",
  "test/membership-order.test.ts",
  "test/membership-recovery.model.test.ts",
  "test/metrics.test.ts",
  "test/openapi.test.ts",
  "test/ordered-frames.test.ts",
  "test/pending-capabilities.test.ts",
  "test/pending-revocations.test.ts",
  "test/push-units.test.ts",
  "test/rate-limiter.properties.test.ts",
  "test/rate-limiters.test.ts",
  "test/record-release.test.ts",
  "test/repository-call.test.ts",
  "test/secret-rules.properties.test.ts",
  "test/session-expiry.test.ts",
  "test/setup-deadline.test.ts",
  "test/socket-corking.test.ts",
  "test/startup-secrets.test.ts",
  "test/stream-write-queue.model.test.ts",
  "test/upgrade-handshake.test.ts",
  "test/validation.test.ts",
  "test/webhook-units.test.ts",
];

const integrationExclude = process.env["FUZZ_NIGHTLY"]
  ? [...configDefaults.exclude, ...UNIT_SUITES]
  : [...configDefaults.exclude, ...UNIT_SUITES, NIGHTLY_SUITES];

export default defineConfig({
  test: {
    execArgv: process.env["MEMORY_BUDGET"] === "1" ? ["--expose-gc"] : [],
    fsModuleCache: true,
    projects: [
      {
        test: {
          name: "unit",
          pool: "threads",
          isolate: false,
          fileParallelism: true,
          include: UNIT_SUITES,
        },
      },
      {
        test: {
          name: "integration",
          // Integration suites share a database and clear tables during setup.
          fileParallelism: false,
          include: ["test/**/*.test.ts"],
          exclude: integrationExclude,
        },
      },
    ],
  },
});
