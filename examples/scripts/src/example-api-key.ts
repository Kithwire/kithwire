/** The example backend's API key. Backend-only: never import this from a client. */
import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Private and gitignored, like seed-output.json; only this backend reads it. */
export const EXAMPLE_API_KEY_PATH = fileURLToPath(
  new URL("../../backend-api-key.json", import.meta.url),
);
/** The key's name in the Application; `pnpm seed` rolls it rather than adding keys. */
export const EXAMPLE_API_KEY_NAME = "examples";
/** What the seed and the session backend call. */
export const EXAMPLE_API_KEY_GRANTS = [
  "policy.write",
  "users.write",
  "users.rate_limits",
  "sessions.issue",
  "channels.write",
  "members.write",
  "admins.assign",
] as const;

const API_KEY = /^kithwire_sk_[A-Za-z0-9_-]{43}$/;
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The stored key of `applicationId`; none when absent, unreadable or another Application's. */
export function readExampleApiKey(
  applicationId: string,
  path = EXAMPLE_API_KEY_PATH,
): string | undefined {
  let stored: unknown;
  try {
    stored = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof stored !== "object" || stored === null) return undefined;
  const { applicationId: app, secret } = stored as Record<string, unknown>;
  return app === applicationId &&
    typeof secret === "string" &&
    API_KEY.test(secret)
    ? secret
    : undefined;
}

export function writeExampleApiKey(
  applicationId: string,
  secret: string,
  path = EXAMPLE_API_KEY_PATH,
): void {
  writeFileSync(path, `${JSON.stringify({ applicationId, secret })}\n`, {
    mode: 0o600,
  });
  chmodSync(path, 0o600);
}

/** Runs a command and returns its standard output. */
export type RunCommand = (command: string, args: string[]) => string;

const runInRepo: RunCommand = (command, args) =>
  execFileSync(command, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });

/**
 * Creates the `examples` key of the Application, or rolls it when it exists,
 * through `pnpm apikey:create` (a direct database write with DATABASE_URL),
 * so re-seeding never piles up keys. Returns the new secret.
 */
export function createExampleApiKey(
  applicationId: string,
  run: RunCommand = runInRepo,
): string {
  const output = run("pnpm", [
    "--silent",
    "apikey:create",
    applicationId,
    EXAMPLE_API_KEY_NAME,
    "--grants",
    EXAMPLE_API_KEY_GRANTS.join(","),
    "--roll",
  ]);
  const secret = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => API_KEY.test(line))
    .at(-1);
  if (secret === undefined)
    throw new Error(
      `pnpm apikey:create printed no API key for ${applicationId}`,
    );
  return secret;
}
