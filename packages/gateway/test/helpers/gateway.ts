import { compileSigningKeys } from "../../src/auth/keys";
import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { Redacted } from "effect";
import { CONFIG_DEFAULTS, type Config } from "../../src/config";
import { DEFAULT_FANOUT_RETRY } from "../../src/fanout/fanout-retry";
import {
  startGateway,
  type GatewayOptions,
  type GatewayTimings,
} from "../../src/gateway";
import { DATABASE_URL } from "./database";
import { TEST_SIGNING_KEYS } from "./jwt";
const TEST_HOST = "127.0.0.1";
const TEST_GATEWAY_TIMINGS: GatewayTimings = {
  drainMs: 50,
  listenerProbe: { intervalMs: 1000, timeoutMs: 1000, hardTimeoutMs: 20_000 },
  fanoutRetry: DEFAULT_FANOUT_RETRY,
  pingIntervalMs: 1000,
};

export interface TestGateway {
  config: Readonly<Config>;
  wsUrl: string;
  httpUrl: string;
  logs: Array<Record<string, unknown>>;
  stop(): Promise<void>;
}

// Settings a test overrides; the database URL as plain text.
export type TestConfigOverrides = Partial<Omit<Config, "databaseUrl">> & {
  databaseUrl?: string;
};

// The Console as a deployment enables it by default; tests sign in from
// TEST_CONSOLE_ORIGIN and serve a small stand-in for its static export.
// Better Auth's rate limits, on in every deployment, are off so that suites
// signing many Operators in from 127.0.0.1 are not throttled
// (operator-rate-limit.test.ts turns them on).
export const TEST_CONSOLE_ORIGIN = "http://console.test";
export const TEST_CONSOLE_DIR = fileURLToPath(
  new URL("../fixtures/console", import.meta.url),
);
export const TEST_CONSOLE: Extract<Config["console"], { enabled: true }> = {
  enabled: true,
  authSecret: Redacted.make(randomBytes(32).toString("hex")),
  ownerEmail: undefined,
  publicUrl: undefined,
  trustedOrigins: [TEST_CONSOLE_ORIGIN],
  directory: TEST_CONSOLE_DIR,
  trustedProxies: [],
  rateLimit: false,
};

export function testConfig({
  databaseUrl = DATABASE_URL,
  ...overrides
}: TestConfigOverrides = {}): Config {
  const s3Endpoint =
    overrides.s3Endpoint ??
    process.env["TEST_S3_ENDPOINT"] ??
    "http://localhost:9000";
  return {
    port: 0,
    databaseUrl: Redacted.make(databaseUrl),
    signingKeys: Redacted.make(compileSigningKeys(TEST_SIGNING_KEYS)),
    s3Endpoint,
    // As when S3_PUBLIC_ENDPOINT is unset: clients use the gateway's endpoint.
    s3PublicEndpoint: s3Endpoint,
    metricsBearerToken: undefined,
    s3AccessKey: Redacted.make(
      process.env["TEST_S3_ACCESS_KEY"] ?? "rustfsadmin",
    ),
    s3SecretKey: Redacted.make(
      process.env["TEST_S3_SECRET_KEY"] ?? "rustfsadmin",
    ),
    s3Bucket: process.env["TEST_S3_BUCKET"] ?? "kithwire-uploads",
    corsOrigins: true,
    console: TEST_CONSOLE,
    ...CONFIG_DEFAULTS,
    // Test receivers listen on 127.0.0.1.
    webhookAllowPrivateNetworks: true,
    webhookRequireHttps: false,
    authorizationSnapshots:
      process.env["AUTHORIZATION_SNAPSHOTS"] === "off" ? "off" : "on",
    ...overrides,
  };
}

export async function startTestGateway(
  overrides: TestConfigOverrides = {},
  options: Partial<GatewayOptions> = {},
): Promise<TestGateway> {
  const config = testConfig(overrides);
  const logs: Array<Record<string, unknown>> = [];
  const logDestination = new Writable({
    write(chunk, _encoding, done) {
      logs.push(JSON.parse(chunk.toString()));
      done();
    },
  });
  const gateway = await startGateway(config, {
    host: TEST_HOST,
    ...TEST_GATEWAY_TIMINGS,
    logDestination,
    ...options,
  });
  return {
    config,
    wsUrl: `ws://${TEST_HOST}:${gateway.port}/ws`,
    httpUrl: `http://${TEST_HOST}:${gateway.port}`,
    logs,
    stop: gateway.stop,
  };
}
