import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { DATABASE_URL } from "./helpers/database";

// The gateway as `pnpm start` and the image run it, up to the point where it
// reads its configuration: it must stop there, before it opens a connection.
const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const template = parseEnv(
  readFileSync(new URL("../../../.env.example", import.meta.url), "utf8"),
);
// What .env.example shipped in both secret fields until it shipped them empty.
const OLD_PLACEHOLDER = "<generate-with-openssl-rand-hex-32>";
// Accepted secrets, made for this run.
const GOOD_KEYS = JSON.stringify({
  active: "k1",
  keys: { k1: randomBytes(32).toString("hex") },
});
const GOOD_SECRET = randomBytes(32).toString("hex");

const start = (
  secrets: Record<string, string>,
): Promise<{ status: number | null; output: string }> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", entry],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        // Set, even when empty, so no developer .env supplies them instead.
        env: {
          PATH: process.env["PATH"],
          HOME: process.env["HOME"],
          NODE_ENV: "production",
          DATABASE_URL,
          PORT: "0",
          S3_ACCESS_KEY: "startup-fixture",
          S3_SECRET_KEY: "startup-fixture",
          CONSOLE_ENABLED: "true",
          ...secrets,
        },
        encoding: "utf8",
        timeout: 60_000,
      },
      (error, stdout, stderr) => {
        const status =
          error === null
            ? 0
            : typeof error.code === "number"
              ? error.code
              : null;
        resolve({ status, output: stdout + stderr });
      },
    );
  });

describe("gateway startup", () => {
  it.concurrent("refuses the signing key an old .env.example shipped", async () => {
    const { status, output } = await start({
      SESSION_SIGNING_KEYS: JSON.stringify({
        active: "dev",
        keys: { dev: OLD_PLACEHOLDER },
      }),
      CONSOLE_AUTH_SECRET: GOOD_SECRET,
    });
    expect(status).not.toBe(0);
    expect(status).not.toBeNull();
    expect(output).toContain(
      "SESSION_SIGNING_KEYS keys.dev is a placeholder published in the Kithwire repository",
    );
    expect(output).not.toContain(OLD_PLACEHOLDER);
  }, 90_000);

  it.concurrent("refuses the Console secret an old .env.example shipped", async () => {
    const { status, output } = await start({
      SESSION_SIGNING_KEYS: GOOD_KEYS,
      CONSOLE_AUTH_SECRET: OLD_PLACEHOLDER,
    });
    expect(status).not.toBe(0);
    expect(status).not.toBeNull();
    expect(output).toContain(
      "CONSOLE_AUTH_SECRET is a placeholder published in the Kithwire repository",
    );
    expect(output).not.toContain(OLD_PLACEHOLDER);
  }, 90_000);

  it.concurrent("refuses the secrets of today's .env.example, which are empty", async () => {
    const { status, output } = await start({
      SESSION_SIGNING_KEYS: template["SESSION_SIGNING_KEYS"] ?? "missing",
      CONSOLE_AUTH_SECRET: template["CONSOLE_AUTH_SECRET"] ?? "missing",
    });
    expect(template["SESSION_SIGNING_KEYS"]).toBe("");
    expect(template["CONSOLE_AUTH_SECRET"]).toBe("");
    expect(status).not.toBe(0);
    expect(status).not.toBeNull();
    expect(output).toContain("SESSION_SIGNING_KEYS is required");
  }, 90_000);
});
