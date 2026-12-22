import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareBucket } from "../rustfs-bucket.mjs";
import { readEnvironment, rustfsConfig } from "../rustfs-config.mjs";

async function server(t, handler) {
  const http = createServer(handler);
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => http.close(resolve)));
  return `http://127.0.0.1:${http.address().port}`;
}

test("loads local S3 settings safely and lets exported settings override aliases", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "kithwire-rustfs-config-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, ".env");
  writeFileSync(
    path,
    'S3_ENDPOINT=http://127.0.0.1:19199\nS3_BUCKET="custom-bucket"\nRUSTFS_ACCESS_KEY=local-user\nRUSTFS_SECRET_KEY="local-secret-$()"\n',
  );
  const config = rustfsConfig(
    readEnvironment({ S3_ACCESS_KEY: "exported-user" }, path),
  );
  assert.equal(config.endpoint, "http://127.0.0.1:19199");
  assert.equal(config.bucket, "custom-bucket");
  assert.equal(config.accessKeyId, "exported-user");
  assert.equal(config.secretAccessKey, "local-secret-$()");
});

test("bounds readiness and rejects invalid endpoint config without exposing credentials", () => {
  assert.throws(
    () => rustfsConfig({ S3_ENDPOINT: "http://secret@localhost:9000" }),
    /without credentials/,
  );
  assert.throws(
    () => rustfsConfig({ KITHWIRE_STORAGE_TIMEOUT_MS: "Infinity" }),
    /between/,
  );
});

test("waits through starting storage before checking and creating a missing bucket", async (t) => {
  let ready = false;
  let probes = 0;
  const endpoint = await server(t, (_request, response) => {
    ready = ++probes > 1;
    response.writeHead(ready ? 200 : 503).end();
  });
  let exists = false;
  let creates = 0;
  await prepareBucket(
    { endpoint, bucket: "test", timeoutMs: 1_000 },
    {
      head: async () => {
        assert.equal(ready, true);
        if (!exists) throw { $metadata: { httpStatusCode: 404 } };
      },
      create: async () => {
        creates++;
        exists = true;
      },
    },
  );
  assert.equal(creates, 1);
  assert.equal(exists, true);
  await prepareBucket(
    { endpoint, bucket: "test", timeoutMs: 1_000 },
    {
      head: async () => {},
      create: async () => {
        creates++;
      },
    },
  );
  assert.equal(creates, 1);
});

test("refuses access errors instead of treating them as missing buckets", async (t) => {
  const endpoint = await server(t, (_request, response) => response.end());
  const denied = Object.assign(new Error("Access denied"), {
    $metadata: { httpStatusCode: 403 },
  });
  let creates = 0;
  await assert.rejects(
    prepareBucket(
      { endpoint, bucket: "test", timeoutMs: 200 },
      {
        head: async () => {
          throw denied;
        },
        create: async () => {
          creates++;
        },
      },
    ),
    denied,
  );
  assert.equal(creates, 0);
});

test("reports a deadline or dead process before any bucket mutation", async (t) => {
  const endpoint = await server(t, (_request, response) =>
    response.writeHead(503).end(),
  );
  let mutations = 0;
  const operations = {
    head: async () => {
      mutations++;
    },
    create: async () => {
      mutations++;
    },
  };
  await assert.rejects(
    prepareBucket({ endpoint, bucket: "test", timeoutMs: 40 }, operations),
    /timed out/,
  );
  await assert.rejects(
    prepareBucket(
      { endpoint, bucket: "test", timeoutMs: 60_000 },
      operations,
      () => false,
    ),
    /exited/,
  );
  assert.equal(mutations, 0);
});

async function runRustfs(t, script, endpoint) {
  const directory = mkdtempSync(join(tmpdir(), "kithwire-rustfs-startup-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const binary = join(directory, "rustfs");
  writeFileSync(binary, `#!${process.execPath}\n${script}`, { mode: 0o700 });
  const child = spawn(
    process.execPath,
    [new URL("../ci-rustfs.mjs", import.meta.url).pathname, binary],
    {
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: directory,
        S3_ENDPOINT: endpoint,
        S3_ACCESS_KEY: "fixture-user",
        S3_SECRET_KEY: "fixture-secret",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const timeout = setTimeout(() => child.kill(), 4_000);
  const code = await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(timeout);
  return {
    code,
    output,
    log: readFileSync(join(directory, "kithwire-rustfs.log"), "utf8"),
  };
}

test("CI storage detects an exited process promptly and prints its diagnostic log", async (t) => {
  const started = Date.now();
  const result = await runRustfs(
    t,
    'console.error("storage-startup-marker"); process.exit(9);',
    "http://127.0.0.1:1",
  );
  assert.equal(result.code, 1);
  assert.match(result.output, /exited before readiness/);
  assert.match(result.output, /storage-startup-marker/);
  assert.ok(Date.now() - started < 3_000);
});

test("CI bucket initialization failure prints storage logs and redacts credentials", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "kithwire-rustfs-error-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const marker = join(directory, "ready");
  const endpoint = await server(t, (request, response) => {
    if (request.url === "/health/ready")
      response.writeHead(existsSync(marker) ? 200 : 503).end();
    else
      response
        .writeHead(403, { "Content-Type": "application/xml" })
        .end(
          "<Error><Code>AccessDenied</Code><Message>Access denied</Message></Error>",
        );
  });
  const result = await runRustfs(
    t,
    `console.error("bucket-error-marker fixture-secret"); require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ready"); setInterval(() => {}, 1000);`,
    endpoint,
  );
  assert.equal(result.code, 1);
  assert.match(result.output, /403/);
  assert.match(result.output, /bucket-error-marker \[redacted\]/);
  assert.doesNotMatch(result.output, /fixture-secret/);
});
