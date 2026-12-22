import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";

if (!process.env.GITHUB_ENV) throw new Error("CI environment is required");
const signingKey = randomBytes(32).toString("hex");
const keys = JSON.stringify({ active: "ci", keys: { ci: signingKey } });
const consoleSecret = randomBytes(32).toString("hex");
for (const secret of [signingKey, keys, consoleSecret])
  console.log(`::add-mask::${secret}`);
appendFileSync(
  process.env.GITHUB_ENV,
  `SESSION_SIGNING_KEYS=${keys}\nCONSOLE_AUTH_SECRET=${consoleSecret}\n`,
);
