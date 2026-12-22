import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readEnvironment, rustfsConfig } from "../rustfs-config.mjs";
import { rustfsEndpoint } from "../rustfs-endpoint.mjs";

const gatewayRequire = createRequire(
  new URL("../../packages/gateway/package.json", import.meta.url),
);
const dotenv = gatewayRequire("dotenv");

test("a published loopback port translates to the container's listening port", () => {
  assert.equal(
    rustfsEndpoint("http://localhost:19000", {
      container: { ports: { "9000/tcp": [{ HostPort: "19000" }] } },
    }),
    "http://127.0.0.1:9000",
  );
});

test("an explicit custom internal port is preserved and a default uses --address", () => {
  const container = {
    ports: {},
    args: ["/data", "--address", ":19099"],
  };
  assert.equal(
    rustfsEndpoint("http://127.0.0.1:19099", { container }),
    "http://127.0.0.1:19099",
  );
  assert.equal(
    rustfsEndpoint(undefined, { container }),
    "http://127.0.0.1:19099",
  );
});

test("a bridge fallback uses the host alias but preserves a remote endpoint", () => {
  assert.equal(
    rustfsEndpoint("http://[::1]:19000/storage", {
      hostAlias: "host.docker.internal",
    }),
    "http://host.docker.internal:19000/storage",
  );
  assert.equal(
    rustfsEndpoint("https://storage.example.test:9443/path", {
      container: { ports: { "9000/tcp": [{ HostPort: "9443" }] } },
      hostAlias: "host.docker.internal",
    }),
    "https://storage.example.test:9443/path",
  );
});

test("explicit IPv6 loopback remains IPv6 inside the server namespace", () => {
  const container = {
    ports: {},
    args: ["/data", "--address", "[::1]:19099"],
  };
  assert.equal(
    rustfsEndpoint("http://[::1]:19099", { container }),
    "http://[::1]:19099",
  );
  container.ports = { "19099/tcp": [{ HostPort: "19000" }] };
  assert.equal(
    rustfsEndpoint("http://[::1]:19000", { container }),
    "http://[::1]:19099",
  );
});

test("empty exports suppress .env before defaults, matching gateway dotenv loading", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "kithwire-rustfs-env-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, ".env");
  writeFileSync(
    file,
    "S3_BUCKET=fixture-env-bucket\nS3_ACCESS_KEY=fixture-user\nS3_SECRET_KEY=fixture-secret\n",
  );
  const exported = { S3_BUCKET: "", S3_ACCESS_KEY: "", S3_SECRET_KEY: "" };
  const gatewayEnvironment = { ...exported };
  const result = dotenv.config({
    path: file,
    processEnv: gatewayEnvironment,
    quiet: true,
  });
  assert.equal(result.error, undefined);
  assert.deepEqual(readEnvironment(exported, file), gatewayEnvironment);
  const config = rustfsConfig(gatewayEnvironment);
  assert.equal(config.bucket, "kithwire-uploads");
  assert.equal(config.accessKeyId, "rustfsadmin");
  assert.equal(config.secretAccessKey, "rustfsadmin");
  const aliases = rustfsConfig(
    readEnvironment(
      {
        ...exported,
        RUSTFS_ROOT_USER: "fixture-root",
        RUSTFS_ROOT_PASSWORD: "fixture-password",
      },
      file,
    ),
  );
  assert.equal(aliases.accessKeyId, "fixture-root");
  assert.equal(aliases.secretAccessKey, "fixture-password");
  assert.equal(
    rustfsConfig(readEnvironment({ S3_BUCKET: "fixture-export-bucket" }, file))
      .bucket,
    "fixture-export-bucket",
  );
});
