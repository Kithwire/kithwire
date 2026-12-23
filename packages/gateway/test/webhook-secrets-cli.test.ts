import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { compileSigningKeys } from "../src/auth/keys";
import {
  generateWebhookSecret,
  openWebhookSecret,
  sealWebhookSecret,
} from "../src/webhooks/secrets";
import {
  openPushCredential,
  sealPushCredential,
} from "../src/push/credentials";
import { createFixturePool, DATABASE_URL } from "./helpers/database";
import { TEST_SIGNING_KEYS } from "./helpers/jwt";

// `pnpm webhooks:secrets`: what an operator runs before retiring a session
// signing key (docs/webhooks.md, "Webhook secrets").

const APP = "secrets-cli";
const NEXT_KEY = randomBytes(32).toString("hex");
const OLD = TEST_SIGNING_KEYS.active;
const ROTATING = {
  active: "next",
  keys: { ...TEST_SIGNING_KEYS.keys, next: NEXT_KEY },
};
const RETIRED = { active: "next", keys: { next: NEXT_KEY } };
const pool = createFixturePool();
const secrets: Array<string> = [];

beforeAll(async () => {
  await pool.query(
    "INSERT INTO applications (id, name) VALUES ($1, 'Secrets CLI') ON CONFLICT DO NOTHING",
    [APP],
  );
  // The report is deployment-wide.
  await pool.query("DELETE FROM webhook_endpoints");
  await pool.query("DELETE FROM push_configs");
});
afterEach(async () => {
  await pool.query("DELETE FROM webhook_endpoints");
  await pool.query("DELETE FROM push_configs");
});
afterAll(async () => {
  await pool.query("DELETE FROM applications WHERE id = $1", [APP]);
  await pool.end();
});

// An endpoint whose secret a gateway on `keys` sealed.
const endpoint = async (keys: typeof ROTATING | typeof TEST_SIGNING_KEYS) => {
  const id = randomUUID();
  const secret = generateWebhookSecret();
  secrets.push(secret);
  const sealed = sealWebhookSecret(compileSigningKeys(keys), id, secret);
  await pool.query(
    "INSERT INTO webhook_endpoints (id, application_id, url, events, secret_kid, secret_sealed) VALUES ($1, $2, 'https://hooks.example.com/kithwire', '{message.new}', $3, $4)",
    [id, APP, sealed.kid, sealed.sealed],
  );
  return { id, secret };
};

const script = fileURLToPath(
  new URL("../scripts/webhook-secrets.ts", import.meta.url),
);
const run = (keys: unknown, ...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: {
      ...process.env,
      DATABASE_URL,
      SESSION_SIGNING_KEYS: JSON.stringify(keys),
    },
    encoding: "utf8",
  });

it("fails while a key other than the active one is needed, reseals on request, and then says every other key can go", async () => {
  const old = await endpoint(TEST_SIGNING_KEYS);
  await endpoint(TEST_SIGNING_KEYS);
  await endpoint(ROTATING);

  const needed = run(ROTATING);
  expect(needed.status, needed.stderr).toBe(1);
  expect(needed.stdout).toContain("active signing key: next");
  expect(needed.stdout).toContain(
    `key ${OLD}: 2 endpoint(s), configured, still needed`,
  );
  expect(needed.stdout).toContain("key next: 1 endpoint(s), active");
  expect(needed.stdout).toContain(
    "not sealed under the active key: 2 endpoint(s) (of which no configured key opens: 0)",
  );
  // The failure is logged with the rest.
  expect(needed.stdout).toContain("--reseal");

  const resealed = run(ROTATING, "--reseal");
  expect(resealed.status, resealed.stderr).toBe(0);
  expect(resealed.stdout).toContain("resealed under the active key: 2");
  expect(resealed.stdout).toContain("key next: 3 endpoint(s), active");
  expect(resealed.stdout).toContain("Every other signing key can be retired.");

  // With the old key gone from the configuration, nothing needs it, and the
  // secret is the one the receiver has.
  const retired = run(RETIRED);
  expect(retired.status, retired.stderr).toBe(0);
  const { rows } = await pool.query(
    "SELECT secret_kid AS kid, secret_sealed AS sealed FROM webhook_endpoints WHERE id = $1",
    [old.id],
  );
  expect(openWebhookSecret(compileSigningKeys(RETIRED), old.id, rows[0])).toBe(
    old.secret,
  );
  // Key ids and counts only.
  for (const result of [needed, resealed, retired])
    for (const secret of secrets) {
      expect(result.stdout).not.toContain(secret);
      expect(result.stderr).not.toContain(secret);
    }
});

it("reports secrets sealed under a key that is not configured, which resealing cannot help", async () => {
  await endpoint(TEST_SIGNING_KEYS);

  const stranded = run(RETIRED, "--reseal");

  expect(stranded.status).toBe(1);
  expect(stranded.stdout).toContain("resealed under the active key: 0");
  expect(stranded.stdout).toContain(
    `key ${OLD}: 1 endpoint(s), NOT CONFIGURED`,
  );
  expect(stranded.stdout).toContain(
    "not sealed under the active key: 1 endpoint(s) (of which no configured key opens: 1)",
  );
  expect(stranded.stdout).toContain("roll those endpoints' secrets");
});

it("counts and reseals Firebase credentials too: a key they need cannot go", async () => {
  const privateKey = "-----BEGIN PRIVATE KEY----- kept to itself";
  const sealed = sealPushCredential(
    compileSigningKeys(TEST_SIGNING_KEYS),
    APP,
    privateKey,
  );
  await pool.query(
    "INSERT INTO push_configs (application_id, project_id, client_email, credential_kid, credential_sealed) VALUES ($1, 'demo-project', 'a@b.test', $2, $3)",
    [APP, sealed.kid, sealed.sealed],
  );

  const needed = run(ROTATING);
  expect(needed.status, needed.stderr).toBe(1);
  expect(needed.stdout).toContain(
    `key ${OLD}: 1 push credential(s), configured, still needed`,
  );

  const stranded = run(RETIRED, "--reseal");
  expect(stranded.status).toBe(1);
  expect(stranded.stdout).toContain("service accounts again");

  const resealed = run(ROTATING, "--reseal");
  expect(resealed.status, resealed.stderr).toBe(0);
  expect(resealed.stdout).toContain("Every other signing key can be retired.");
  const { rows } = await pool.query(
    "SELECT credential_kid AS kid, credential_sealed AS sealed FROM push_configs WHERE application_id = $1",
    [APP],
  );
  expect(openPushCredential(compileSigningKeys(RETIRED), APP, rows[0])).toBe(
    privateKey,
  );
  for (const result of [needed, stranded, resealed])
    expect(result.stdout + result.stderr).not.toContain("kept to itself");
});

it("refuses to run without its configuration", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", script], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, DATABASE_URL, SESSION_SIGNING_KEYS: "" },
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Usage: webhooks:secrets");
});
