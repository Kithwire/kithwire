import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifyClientReadiness } from "../ci-client-readiness.mjs";
import { printServiceLogs } from "../ci-processes.mjs";
import { ciSecrets } from "../ci-secrets.mjs";

async function fixture(t, route) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({
      path: request.url,
      authorization: request.headers.authorization,
    });
    route(request, response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    requests,
    seed: {
      gatewayUrl: url,
      users: [{ id: "alice", token: "fixture-token" }],
      channels: [{ id: "channel" }],
    },
    options: {
      gateway: { isAlive: () => true },
      probeStoredProfile: async () => {},
      timeoutMs: 1_000,
    },
  };
}

test("verifies an authenticated database route and the stored profile", async (t) => {
  const { requests, seed, options } = await fixture(t, (request, response) => {
    if (request.url === "/health") response.end();
    else response.end(JSON.stringify({ id: "channel" }));
  });
  let checked = false;
  await verifyClientReadiness(seed, {
    ...options,
    probeStoredProfile: async () => {
      checked = true;
    },
  });
  assert.equal(checked, true);
  assert.equal(requests.at(-1).path, "/channels/channel");
  assert.equal(requests.at(-1).authorization, "Bearer fixture-token");
});

test("healthy port cannot hide an authenticated database failure", async (t) => {
  const { seed, options } = await fixture(t, (request, response) => {
    if (request.url === "/health") response.end();
    else response.writeHead(500).end();
  });
  await assert.rejects(verifyClientReadiness(seed, options), /HTTP 500/);
});

test("an incomplete stored profile fails readiness", async (t) => {
  const { seed, options } = await fixture(t, (request, response) => {
    if (request.url === "/health") response.end();
    else response.end(JSON.stringify({ id: "channel" }));
  });
  await assert.rejects(
    verifyClientReadiness(seed, {
      ...options,
      probeStoredProfile: async () => {
        throw new Error("Profile row missing");
      },
    }),
    /Profile row missing/,
  );
});

test("a dead gateway blocks native tests immediately", async (t) => {
  const { seed, options, requests } = await fixture(t, (_request, response) =>
    response.end(),
  );
  await assert.rejects(
    verifyClientReadiness(seed, {
      ...options,
      gateway: { isAlive: () => false },
    }),
    /exited/,
  );
  assert.equal(requests.length, 0);
});

test("printed service logs redact signing keys, storage keys, API and Console secrets and every seeded session", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "kithwire-ci-secrets-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // Made for this run: no accepted signing key is committed.
  const signingKey = randomBytes(32).toString("hex");
  const environment = {
    S3_ACCESS_KEY: "fixture-access",
    S3_SECRET_KEY: "fixture-secret",
    SESSION_SIGNING_KEYS: JSON.stringify({
      active: "ci",
      keys: { ci: signingKey },
    }),
    CONSOLE_AUTH_SECRET: "fixture-console-secret",
    KITHWIRE_API_KEY: "kithwire_sk_fixture-api-key",
  };
  const seed = {
    users: [{ token: "alice-session" }, { token: "bob-session" }],
    agent: { token: "agent-session" },
  };
  const values = [
    signingKey,
    "fixture-access",
    "fixture-secret",
    "fixture-console-secret",
    "kithwire_sk_fixture-api-key",
    "alice-session",
    "bob-session",
    "agent-session",
  ];
  const log = join(directory, "service.log");
  writeFileSync(log, values.join("\n"));
  const printed = [];
  t.mock.method(console, "error", (line) => printed.push(line));

  printServiceLogs([log], ciSecrets(environment, seed));

  const output = printed.join("\n");
  for (const value of values) assert.equal(output.includes(value), false);
});
