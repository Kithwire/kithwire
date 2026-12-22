// What the two Compose files expose, read from the container runtime's own
// rendering of them (`compose config`): the development file publishes only
// on loopback, and the deployable file has no default secret, publishes
// neither Postgres nor the RustFS console, and never hands the gateway RustFS's
// root credential or the Postgres role that owns the schema. Run by
// scripts/test/rustfs-network.sh:
//   node scripts/test/compose-exposure.mjs <docker|podman>
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const runtime = process.argv[2] ?? "docker";
const directory = mkdtempSync(join(tmpdir(), "kithwire-compose-exposure-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));

// Fixture values only: none is used to start anything.
const REQUIRED = {
  POSTGRES_PASSWORD: "fixturepostgrespassword",
  GATEWAY_DB_PASSWORD: "fixturegatewaydbpassword",
  RUSTFS_ROOT_USER: "fixture-root",
  RUSTFS_ROOT_PASSWORD: "fixture-root-password",
  S3_ACCESS_KEY: "fixture-gateway",
  S3_SECRET_KEY: "fixture-gateway-secret",
  SESSION_SIGNING_KEYS: '{"active":"k","keys":{"k":"fixture"}}',
  S3_PUBLIC_ENDPOINT: "https://files.fixture.example",
  CORS_ORIGINS: "https://app.fixture.example",
};
const SETTINGS = [
  ...Object.keys(REQUIRED),
  "S3_BUCKET",
  "RUSTFS_ACCESS_KEY",
  "RUSTFS_SECRET_KEY",
  "RUSTFS_BIND",
  "GATEWAY_BIND",
  "CONSOLE_ENABLED",
  "CONSOLE_AUTH_SECRET",
  "KITHWIRE_OWNER_EMAIL",
  "CONSOLE_PUBLIC_URL",
  "CONSOLE_TRUSTED_ORIGINS",
  "CONSOLE_TRUSTED_PROXIES",
  "METRICS_BEARER_TOKEN",
  "HTTP_LISTEN_BACKLOG",
  "KITHWIRE_RUSTFS_INIT_IMAGE",
  "KITHWIRE_GATEWAY_IMAGE",
];
// The caller's own settings must not stand in for the file under test.
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !SETTINGS.includes(name)),
);

let files = 0;
function config(composeFile, settings) {
  const envFile = join(directory, `${files++}.env`);
  writeFileSync(
    envFile,
    Object.entries(settings)
      .map(([name, value]) => `${name}='${value}'\n`)
      .join(""),
  );
  return spawnSync(
    runtime,
    [
      "compose",
      "--env-file",
      envFile,
      "-f",
      composeFile,
      "config",
      "--format",
      "json",
    ],
    { env: environment, encoding: "utf8" },
  );
}
const services = (result) => {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).services;
};
const published = (service) => service.ports ?? [];
const onLoopback = (port) => port.host_ip === "127.0.0.1";

// --- docker-compose.yml: development infrastructure --------------------------
const development = services(config("docker-compose.yml", {}));
assert.deepEqual(Object.keys(development).sort(), [
  "postgres",
  "rustfs",
  "rustfs-init",
]);
for (const [name, service] of Object.entries(development))
  assert.ok(
    published(service).every(onLoopback),
    `development ${name} publishes a port beyond loopback`,
  );
assert.equal(published(development.postgres).length, 1);
assert.equal(published(development.rustfs).length, 2);
assert.equal(development.rustfs.environment.RUSTFS_CONSOLE_ENABLE, "true");
assert.notEqual(
  development.rustfs.environment.RUSTFS_CORS_ALLOWED_ORIGINS,
  "*",
);
assert.equal(
  services(
    config("docker-compose.yml", {
      CORS_ORIGINS: "https://dev.fixture.example",
    }),
  ).rustfs.environment.RUSTFS_CORS_ALLOWED_ORIGINS,
  "https://dev.fixture.example",
);
console.log(
  "Development Compose publishes Postgres and RustFS on loopback only.",
);

// --- deploy/docker-compose.yml: no default secret ----------------------------
const DEPLOY = "deploy/docker-compose.yml";
for (const name of Object.keys(REQUIRED)) {
  const { [name]: _omitted, ...others } = REQUIRED;
  for (const settings of [others, { ...others, [name]: "" }]) {
    const result = config(DEPLOY, settings);
    assert.notEqual(result.status, 0, `${name} is not required`);
    assert.match(result.stderr, new RegExp(`Set ${name} in deploy/\\.env`));
  }
}
console.log(
  `Deployable Compose refuses to start without ${Object.keys(REQUIRED).join(", ")}.`,
);

const deployed = services(config(DEPLOY, REQUIRED));
assert.deepEqual(published(deployed.postgres), []);
assert.deepEqual(published(deployed.migrate), []);
assert.deepEqual(
  published(deployed.rustfs).map((port) => port.target),
  [9000],
);
assert.ok(published(deployed.rustfs).every(onLoopback));
assert.ok(published(deployed.gateway).every(onLoopback));
assert.equal(deployed.rustfs.environment.RUSTFS_CONSOLE_ENABLE, "false");
assert.ok(!deployed.rustfs.command.join(" ").includes("--console-address"));
assert.equal(
  deployed.rustfs.environment.RUSTFS_CORS_ALLOWED_ORIGINS,
  REQUIRED.CORS_ORIGINS,
);
// RustFS's root credential reaches the server and its initializer only.
assert.equal(
  deployed["rustfs-init"].environment.S3_ACCESS_KEY,
  REQUIRED.RUSTFS_ROOT_USER,
);
assert.equal(
  deployed["rustfs-init"].environment.RUSTFS_GATEWAY_ACCESS_KEY,
  REQUIRED.S3_ACCESS_KEY,
);
assert.equal(
  deployed["rustfs-init"].environment.RUSTFS_GATEWAY_SECRET_KEY,
  REQUIRED.S3_SECRET_KEY,
);
const gateway = deployed.gateway.environment;
assert.equal(gateway.S3_ACCESS_KEY, REQUIRED.S3_ACCESS_KEY);
assert.equal(gateway.S3_SECRET_KEY, REQUIRED.S3_SECRET_KEY);
assert.equal(gateway.S3_ENDPOINT, "http://rustfs:9000");
assert.equal(gateway.S3_PUBLIC_ENDPOINT, REQUIRED.S3_PUBLIC_ENDPOINT);
assert.equal(gateway.NODE_ENV, "production");
for (const name of ["gateway", "migrate"])
  assert.ok(
    !Object.values(deployed[name].environment).some((value) =>
      value.includes(REQUIRED.RUSTFS_ROOT_PASSWORD),
    ),
    `${name} holds RustFS's root password`,
  );
// Two Postgres roles. The one that owns the schema (the image's bootstrap
// superuser) migrates and makes the gateway's; the running gateway connects
// as its own and is never given the owner's password.
const owner = deployed.postgres.environment.POSTGRES_USER;
const gatewayUrl = new URL(gateway.DATABASE_URL);
assert.notEqual(
  gatewayUrl.username,
  owner,
  "the gateway connects as the Postgres bootstrap superuser",
);
assert.equal(gatewayUrl.password, REQUIRED.GATEWAY_DB_PASSWORD);
assert.ok(
  !Object.values(gateway).some((value) =>
    value.includes(REQUIRED.POSTGRES_PASSWORD),
  ),
  "the gateway holds the schema owner's password",
);
const migration = deployed.migrate.environment;
assert.equal(
  migration.DATABASE_URL,
  `postgres://${owner}:${REQUIRED.POSTGRES_PASSWORD}@postgres:5432/kithwire`,
);
// The migration step makes the role of exactly the URL the gateway uses.
assert.equal(migration.GATEWAY_DATABASE_URL, gateway.DATABASE_URL);
assert.match(deployed.migrate.command.join(" "), /kithwire db:gateway-role/);
// No value a deployment did not choose: neither development default survives.
const rendered = JSON.stringify(deployed);
assert.ok(!rendered.includes("rustfsadmin"));
assert.ok(!rendered.includes("kithwire:kithwire@"));
console.log(
  "Deployable Compose publishes only the gateway and the S3 API, on loopback, and gives the gateway its own storage credential and its own Postgres role.",
);
