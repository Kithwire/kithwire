import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  link,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";
import { completeEnvironment } from "../dev-environment.mjs";

const script = fileURLToPath(
  new URL("../dev-credentials.mjs", import.meta.url),
);
const TEMPLATE = await readFile(
  new URL("../../.env.example", import.meta.url),
  "utf8",
);
const run = promisify(execFile);

// Values somebody chose, which the rules accept: made for this run, so no
// accepted secret is committed.
const chosenSecret = () => randomBytes(32).toString("hex");
const CHOSEN_KEY = chosenSecret();
const CHOSEN_CONSOLE_SECRET = chosenSecret();
// What .env.example shipped in both secret fields before they were emptied.
const OLD_PLACEHOLDER = "<generate-with-openssl-rand-hex-32>";
const SIGNING_KEYS = `'{"active":"old","keys":{"old":"${CHOSEN_KEY}"}}'`;
const PRE_CONSOLE_ENV = `DATABASE_URL=postgres://me@localhost:5432/mine
SESSION_SIGNING_KEYS=${SIGNING_KEYS}
PORT=4100`;

/** A scratch directory holding only the given .env, world-readable as a copied template is. */
async function scratch(t, existing) {
  const directory = await mkdtemp(join(tmpdir(), "kithwire-dev-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  if (existing !== undefined)
    await writeFile(join(directory, ".env"), existing, { mode: 0o644 });
  return directory;
}

/** Runs the script there, with only that directory's .env. */
async function runIn(directory, ...args) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const outcome = await run(process.execPath, [script, ...args], {
    cwd: directory,
    env,
  }).then(
    ({ stdout }) => ({ ok: true, output: stdout }),
    (error) => ({ ok: false, output: error.stderr }),
  );
  const file = join(directory, ".env");
  const text = await readFile(file, "utf8").catch(() => undefined);
  return { ...outcome, text, file };
}

const credentials = async (t, existing, ...args) =>
  runIn(await scratch(t, existing), ...args);

const signingKeyOf = (env) => JSON.parse(env.SESSION_SIGNING_KEYS).keys.dev;

test("a fresh checkout gets a private .env with both credentials", async (t) => {
  const { ok, text, file } = await credentials(t, undefined);
  assert.ok(ok);
  const env = parseEnv(text);
  assert.match(env.SESSION_SIGNING_KEYS, /^\{"active":"dev"/);
  assert.match(env.CONSOLE_AUTH_SECRET, /^[0-9a-f]{64}$/);
  assert.match(text, /^# KITHWIRE_OWNER_EMAIL=/m);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("the shipped template holds no secret, and its check says what to do", async (t) => {
  const template = parseEnv(TEMPLATE);
  assert.equal(template.SESSION_SIGNING_KEYS, "");
  assert.equal(template.CONSOLE_AUTH_SECRET, "");
  const { ok, output, text } = await credentials(t, TEMPLATE, "--check");
  assert.equal(ok, false);
  assert.equal(text, TEMPLATE);
  assert.match(output, /SESSION_SIGNING_KEYS: is not set/);
  assert.match(output, /node scripts\/dev-credentials\.mjs/);
});

test("a copied template gets independent generated secrets and keeps its other lines", async (t) => {
  const { ok, output, text, file } = await credentials(t, TEMPLATE);
  assert.ok(ok, output);
  const env = parseEnv(text);
  assert.match(signingKeyOf(env), /^[0-9a-f]{64}$/);
  assert.match(env.CONSOLE_AUTH_SECRET, /^[0-9a-f]{64}$/);
  assert.notEqual(signingKeyOf(env), env.CONSOLE_AUTH_SECRET);
  assert.match(
    output,
    /Generated SESSION_SIGNING_KEYS and CONSOLE_AUTH_SECRET/,
  );
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  // Only the two secret lines differ from the template.
  const changed = text
    .split("\n")
    .filter((line, index) => line !== TEMPLATE.split("\n")[index]);
  assert.deepEqual(
    changed.map((line) => line.split("=")[0]),
    ["SESSION_SIGNING_KEYS", "CONSOLE_AUTH_SECRET"],
  );
  const second = await credentials(t, TEMPLATE);
  assert.notEqual(signingKeyOf(parseEnv(second.text)), signingKeyOf(env));
});

test("generated secrets go into a new private file, never through the readable one", async (t) => {
  const directory = await scratch(t, TEMPLATE);
  // A second name for the template's file: what anyone who could read the
  // 0644 file sees of it afterwards.
  const readable = join(directory, "readable-copy");
  await link(join(directory, ".env"), readable);

  const { ok, output, text, file } = await runIn(directory);
  assert.ok(ok, output);
  const env = parseEnv(text);
  assert.match(env.CONSOLE_AUTH_SECRET, /^[0-9a-f]{64}$/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  // The readable file was replaced, not written: it never held a secret.
  assert.equal(await readFile(readable, "utf8"), TEMPLATE);
  assert.notEqual((await stat(file)).ino, (await stat(readable)).ino);
  assert.deepEqual((await readdir(directory)).sort(), [
    ".env",
    "readable-copy",
  ]);
});

test("the placeholders an earlier template shipped are replaced, never kept", async (t) => {
  const copied = `DATABASE_URL=postgres://me@localhost:5432/mine
SESSION_SIGNING_KEYS='{"active":"dev","keys":{"dev":"${OLD_PLACEHOLDER}"}}'
CONSOLE_AUTH_SECRET=${OLD_PLACEHOLDER}
PORT=4100
`;
  const refused = await credentials(t, copied, "--check");
  assert.equal(refused.ok, false);
  assert.equal(refused.text, copied);
  assert.match(
    refused.output,
    /SESSION_SIGNING_KEYS: keys\.dev is a placeholder published in the Kithwire repository/,
  );
  assert.ok(!refused.output.includes(OLD_PLACEHOLDER));

  const { ok, output, text } = await credentials(t, copied);
  assert.ok(ok, output);
  assert.ok(!text.includes(OLD_PLACEHOLDER));
  const env = parseEnv(text);
  assert.match(signingKeyOf(env), /^[0-9a-f]{64}$/);
  assert.match(env.CONSOLE_AUTH_SECRET, /^[0-9a-f]{64}$/);
  assert.equal(env.DATABASE_URL, "postgres://me@localhost:5432/mine");
  assert.equal(env.PORT, "4100");
});

test("a pre-Console .env keeps every line and gains the Console secret", async (t) => {
  const { ok, output, text } = await credentials(t, PRE_CONSOLE_ENV);
  assert.ok(ok, output);
  assert.ok(text.startsWith(`${PRE_CONSOLE_ENV}\n`));
  const env = parseEnv(text);
  assert.equal(env.DATABASE_URL, "postgres://me@localhost:5432/mine");
  assert.equal(env.PORT, "4100");
  assert.match(env.SESSION_SIGNING_KEYS, /"old"/);
  assert.match(env.CONSOLE_AUTH_SECRET, /^[0-9a-f]{64}$/);
  assert.match(text, /^# KITHWIRE_OWNER_EMAIL=/m);
  assert.match(output, /Generated CONSOLE_AUTH_SECRET/);
});

test("a complete .env is left byte for byte as it was", async (t) => {
  const complete = `${PRE_CONSOLE_ENV}\nCONSOLE_AUTH_SECRET=${CHOSEN_CONSOLE_SECRET}\nKITHWIRE_OWNER_EMAIL=owner@example.com\n`;
  const { ok, output, text, file } = await credentials(t, complete);
  assert.ok(ok, output);
  assert.equal(text, complete);
  assert.equal((await stat(file)).mode & 0o777, 0o644);
});

test("an existing short Console secret is kept and reported, not replaced", async (t) => {
  const short = `${PRE_CONSOLE_ENV}\nCONSOLE_AUTH_SECRET=short\n# KITHWIRE_OWNER_EMAIL=\n`;
  const { ok, output, text } = await credentials(t, short);
  assert.equal(ok, false);
  assert.equal(text, short);
  assert.match(output, /CONSOLE_AUTH_SECRET: must be at least 32 bytes/);
});

test("a chosen secret that is one repeated character is kept and refused", async (t) => {
  const repeated = `${PRE_CONSOLE_ENV}\nCONSOLE_AUTH_SECRET=${"a".repeat(64)}\n# KITHWIRE_OWNER_EMAIL=\n`;
  const { ok, output, text } = await credentials(t, repeated);
  assert.equal(ok, false);
  assert.equal(text, repeated);
  assert.match(
    output,
    /CONSOLE_AUTH_SECRET: must contain at least 8 different characters/,
  );
});

test("check accepts a disabled Console without its secret and refuses an unknown switch", async (t) => {
  const disabled = await credentials(
    t,
    `${PRE_CONSOLE_ENV}\nCONSOLE_ENABLED=Off\n`,
    "--check",
  );
  assert.ok(disabled.ok, disabled.output);
  const unknown = await credentials(
    t,
    `${PRE_CONSOLE_ENV}\nCONSOLE_ENABLED=disabled\n`,
    "--check",
  );
  assert.equal(unknown.ok, false);
  // The gateway's own refusal at startup (src/console-rules.ts), word for word.
  assert.match(
    unknown.output,
    /CONSOLE_ENABLED: must be true or false \(or 1\/0, yes\/no, on\/off\)/,
  );
});

test("check judges METRICS_BEARER_TOKEN as the gateway does", async (t) => {
  const complete = `${PRE_CONSOLE_ENV}\nCONSOLE_AUTH_SECRET=${CHOSEN_CONSOLE_SECRET}\n`;
  const check = (token) =>
    credentials(t, `${complete}METRICS_BEARER_TOKEN=${token}\n`, "--check");

  const short = await check("too-short");
  assert.equal(short.ok, false);
  assert.match(short.output, /METRICS_BEARER_TOKEN: must be at least 32 bytes/);
  assert.ok(!short.output.includes("too-short"));

  const published = await check(OLD_PLACEHOLDER);
  assert.equal(published.ok, false);
  assert.match(
    published.output,
    /METRICS_BEARER_TOKEN: is a placeholder published in the Kithwire repository/,
  );

  // Unset and empty both mean an open /metrics, as in the gateway.
  assert.ok((await check("")).ok);
  assert.ok((await credentials(t, complete, "--check")).ok);
  assert.ok((await check(chosenSecret())).ok);
});

test("check never writes, even when a credential is missing", async (t) => {
  const { ok, output, text } = await credentials(t, PRE_CONSOLE_ENV, "--check");
  assert.equal(ok, false);
  assert.equal(text, PRE_CONSOLE_ENV);
  assert.match(output, /CONSOLE_AUTH_SECRET/);
});

const neverPublished = () => false;

test("appended settings keep an unterminated last line intact", () => {
  const { generated, text } = completeEnvironment("PORT=1", neverPublished);
  assert.deepEqual(generated, ["SESSION_SIGNING_KEYS", "CONSOLE_AUTH_SECRET"]);
  assert.ok(text.startsWith("PORT=1\nSESSION_SIGNING_KEYS="));
});

test("a commented owner line counts as present, and chosen values are not judged", () => {
  const existing = `SESSION_SIGNING_KEYS=x\nCONSOLE_AUTH_SECRET=y\n#KITHWIRE_OWNER_EMAIL=me@example.com\n`;
  assert.deepEqual(completeEnvironment(existing, neverPublished), {
    generated: [],
    text: existing,
  });
});

test("a signing-key document is regenerated only when every key in it is published", () => {
  const published = (secret) => secret === OLD_PLACEHOLDER;
  const mixed = `SESSION_SIGNING_KEYS='{"active":"new","keys":{"new":"${CHOSEN_KEY}","old":"${OLD_PLACEHOLDER}"}}'\nCONSOLE_AUTH_SECRET=${CHOSEN_CONSOLE_SECRET}\n# KITHWIRE_OWNER_EMAIL=\n`;
  assert.deepEqual(completeEnvironment(mixed, published), {
    generated: [],
    text: mixed,
  });
});
