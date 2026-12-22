// Fuzzes the REST API with Schemathesis against packages/gateway/openapi.json
// (pnpm openapi:generate): positive and negative data, stateful sequences,
// every check. Needs a running gateway and Docker. With the API key it is
// given, it creates a key of its own for the run, provisions a user with a
// session token and a channel through the Admin API, then runs the
// Schemathesis image with hooks.py sending the run's key to /admin routes and
// the session token to client routes. The run's key is revoked at the end.
//
// KITHWIRE_GATEWAY_URL      the gateway (default http://127.0.0.1:3100)
// KITHWIRE_API_KEY          an API key of SCHEMATHESIS_APP (default "default")
//                        holding every key-grantable action
//                        (pnpm apikey:create <app> <name> --grants ...)
// SCHEMATHESIS_MAX_EXAMPLES (default 50), SCHEMATHESIS_MAX_TIME (seconds),
// SCHEMATHESIS_SEED, SCHEMATHESIS_REPORT_DIR (default schemathesis-report)
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY_GRANTABLE_ACTIONS } from "../../src/auth/admin-actions";

const IMAGE = "schemathesis/schemathesis:stable";
const env = process.env;
const gatewayUrl = env["KITHWIRE_GATEWAY_URL"] ?? "http://127.0.0.1:3100";
const app = env["SCHEMATHESIS_APP"] ?? "default";
const operatorKey = env["KITHWIRE_API_KEY"];
if (!operatorKey) throw new Error("KITHWIRE_API_KEY is required");

const request = async (
  key: string,
  method: string,
  path: string,
  body?: unknown,
) => {
  const raw = `/admin/v1/applications/${app}${path}`;
  const response = await fetch(gatewayUrl + raw, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(
      `${method} ${raw}: ${response.status} ${await response.text()}`,
    );
  return (response.status === 204 ? {} : await response.json()) as Record<
    string,
    unknown
  >;
};

// The run's own key, so generated requests that roll or revoke keys never
// touch the operator's.
const runKey = await request(operatorKey, "POST", "/api-keys", {
  name: `schemathesis-${randomUUID().slice(0, 8)}`,
  grants: KEY_GRANTABLE_ACTIONS,
});
const key = String(runKey["secret"]);
const keyId = String(runKey["id"]);
const call = (method: string, path: string, body?: unknown) =>
  request(key, method, path, body);

const user = `schemathesis-${randomUUID().slice(0, 8)}`;
await call("PUT", `/users/${user}`, { nickname: "Schemathesis" });
const session = await call("POST", `/users/${user}/session-tokens`, {});
const channel = await call("POST", "/channels", {
  type: "schemathesis",
  participants: [{ user_id: user, role: "member" }],
});

const gatewayDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// Route identifiers that exist, so channel routes reach their handlers
// instead of answering 404 for a generated id.
writeFileSync(
  resolve(gatewayDir, "scripts/schemathesis/run.toml"),
  [
    "[parameters]",
    `"path.channelId" = "${String(channel["id"])}"`,
    `"path.app" = "${app}"`,
    "",
  ].join("\n"),
);
const reportDir = env["SCHEMATHESIS_REPORT_DIR"] ?? "schemathesis-report";
const args = [
  "run",
  "--rm",
  "--network",
  "host",
  "--user",
  `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
  "-v",
  `${gatewayDir}:/work`,
  "-w",
  "/work/scripts/schemathesis",
  "-e",
  "SCHEMATHESIS_HOOKS=hooks",
  "-e",
  `KITHWIRE_TOKEN=${String(session["token"])}`,
  "-e",
  `KITHWIRE_API_KEY=${key}`,
  "-e",
  `KITHWIRE_API_KEY_ID=${keyId}`,
  IMAGE,
  "--config-file",
  "/work/scripts/schemathesis/run.toml",
  "run",
  "/work/openapi.json",
  "--url",
  gatewayUrl,
  "--checks",
  "all",
  // hooks.py authenticates every request, so the checks that drop or forge
  // credentials would see them restored (test/fuzz and the handshake fuzzer
  // cover missing and invalid credentials). Schema-valid bodies naming users
  // or ids that do not exist are refused with 400 by design. An unlisted
  // method answers 404, or 400 where it matches a parameterized route,
  // rather than 405 (not yet implemented).
  "--exclude-checks",
  "missing_required_header,ignored_auth,positive_data_acceptance,unsupported_method",
  "--mode",
  "all",
  "--phases",
  "examples,coverage,fuzzing,stateful",
  "--max-examples",
  env["SCHEMATHESIS_MAX_EXAMPLES"] ?? "50",
  "--report",
  "junit,ndjson",
  "--report-dir",
  `/work/${reportDir}`,
  ...(env["SCHEMATHESIS_MAX_TIME"]
    ? ["--max-time", env["SCHEMATHESIS_MAX_TIME"]]
    : []),
  ...(env["SCHEMATHESIS_SEED"] ? ["--seed", env["SCHEMATHESIS_SEED"]] : []),
  ...process.argv.slice(2),
];
const { status } = spawnSync("docker", args, { stdio: "inherit" });
await request(operatorKey, "DELETE", `/api-keys/${keyId}`).catch(
  (error: unknown) =>
    console.error("Could not revoke the run's API key", error),
);
process.exit(status ?? 1);
