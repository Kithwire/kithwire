// Development only. Generate fresh credentials locally; never include this file's output in clients.
// A new checkout gets a complete .env. An existing one gets a fresh credential
// wherever it has none (CONSOLE_AUTH_SECRET for a pre-Console checkout; both
// for a copied .env.example, whose values are empty) and keeps every value
// somebody chose. Either way the result is validated with the gateway's own
// rules. --check only validates.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { parseEnv } from "node:util";
import { completeEnvironment, freshEnvironment } from "./dev-environment.mjs";
import { loadGatewayAuth } from "./gateway-auth.mjs";

const auth = await loadGatewayAuth();

if (process.argv.includes("--check")) {
  checkConfiguration();
  console.log("Development authentication configuration is ready.");
  process.exit(0);
}
if (!existsSync(".env")) {
  writePrivately(".env", freshEnvironment());
  console.log(
    "Created private development configuration. pnpm seed creates the example backend's API key.",
  );
} else {
  const existing = readFileSync(".env", "utf8");
  const completed = completeEnvironment(existing, auth.isPublishedSecret);
  // A symbolic link keeps naming its file: the file it names is replaced.
  if (completed.text !== existing)
    writePrivately(realpathSync(".env"), completed.text);
  console.log(
    completed.generated.length > 0
      ? `Generated ${completed.generated.join(" and ")} in the existing .env; its other settings are unchanged.`
      : "Existing development configuration is preserved.",
  );
}
checkConfiguration();

/**
 * Puts the text at the path without it ever being readable by anyone else: a
 * new file, created with mode 0600 before a byte is written, takes the path's
 * place in one rename. A template copied world-readable is never written to,
 * so nobody who could read it sees a secret.
 */
function writePrivately(path, text) {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    // "wx": fails rather than write through a file or link already there.
    const file = openSync(temporary, "wx", 0o600);
    try {
      writeSync(file, text);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, path);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
}

/**
 * Validates every secret and switch the gateway validates at startup, with
 * the gateway's own parsers; names the setting that failed.
 */
function checkConfiguration() {
  const env = {
    ...(existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {}),
    ...process.env,
  };
  check("SESSION_SIGNING_KEYS", () => {
    if ((env.SESSION_SIGNING_KEYS ?? "").trim() === "")
      throw new Error("is not set");
    auth.parseSigningKeys(env.SESSION_SIGNING_KEYS);
  });
  const consoleEnabled = check("CONSOLE_ENABLED", () =>
    auth.parseConsoleEnabled(env.CONSOLE_ENABLED),
  );
  if (consoleEnabled)
    check("CONSOLE_AUTH_SECRET", () => {
      try {
        auth.parseConsoleAuthSecret(env.CONSOLE_AUTH_SECRET ?? "");
      } catch (cause) {
        throw new Error(`${cause.message} (or set CONSOLE_ENABLED=false)`);
      }
    });
  check("METRICS_BEARER_TOKEN", () =>
    auth.parseMetricsBearerToken(env.METRICS_BEARER_TOKEN),
  );
}

function check(setting, validate) {
  try {
    return validate();
  } catch (cause) {
    throw new Error(
      `Configure valid ${setting} before starting development services. A value you set is never replaced: correct it, or empty it and run \`node scripts/dev-credentials.mjs\` to generate one. ${setting}: ${cause.message}`,
      { cause },
    );
  }
}
