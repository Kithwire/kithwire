// Development only: the private .env that dev-credentials.mjs writes or completes.
import { randomBytes } from "node:crypto";
import { parseEnv } from "node:util";

const hexSecret = () => randomBytes(32).toString("hex");

/**
 * The secrets of a signing-key document, or undefined when the text is not
 * one. Only used to recognise a template's placeholder document.
 */
function signingKeySecrets(value) {
  try {
    const secrets = Object.values(JSON.parse(value).keys);
    return secrets.length > 0 &&
      secrets.every((secret) => typeof secret === "string")
      ? secrets
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Generated credentials, in the order a fresh .env lists them: the name, a
 * generator of its .env value, and whether an existing value is one nobody
 * chose (empty, or only what the repository has published).
 */
export const GENERATED_SETTINGS = [
  [
    "SESSION_SIGNING_KEYS",
    () => `'{"active":"dev","keys":{"dev":"${hexSecret()}"}}'`,
    (value, isPublishedSecret) =>
      signingKeySecrets(value)?.every(isPublishedSecret) ?? false,
  ],
  [
    "CONSOLE_AUTH_SECRET",
    hexSecret,
    (value, isPublishedSecret) => isPublishedSecret(value),
  ],
];

const OWNER_HINT = `# The Console's Deployment owner. Startup creates it without a password;
# \`pnpm operator:reset-password <email>\` prints its set-password link.
# KITHWIRE_OWNER_EMAIL=you@example.com
`;

const setting = ([name, generate]) => `${name}=${generate()}\n`;

/** A new development .env with fresh credentials and local service defaults. */
export function freshEnvironment() {
  const [signingKeys, consoleSecret] = GENERATED_SETTINGS;
  return `DATABASE_URL=postgres://kithwire:kithwire@localhost:5432/kithwire
${setting(signingKeys)}${setting(consoleSecret)}S3_ENDPOINT=http://localhost:9000
S3_ACCESS_KEY=rustfsadmin
S3_SECRET_KEY=rustfsadmin
S3_BUCKET=kithwire-uploads
PORT=3100
CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
${OWNER_HINT}`;
}

const assignment = (name) =>
  new RegExp(`^([ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=).*$`, "gm");

/**
 * An existing .env with a fresh credential wherever it has none: one it does
 * not name is appended, and one left empty or still a published placeholder
 * (a copied .env.example) is generated in place. The commented owner line is
 * appended unless the file mentions KITHWIRE_OWNER_EMAIL at all. A value somebody
 * chose is never changed, however weak: the caller's validation reports it.
 */
export function completeEnvironment(existing, isPublishedSecret) {
  const present = parseEnv(existing);
  let text = existing;
  let appended = "";
  const generated = [];
  for (const [name, generate, isUnchosen] of GENERATED_SETTINGS) {
    const value = present[name];
    if (value === undefined) {
      appended += setting([name, generate]);
    } else if (value.trim() === "" || isUnchosen(value, isPublishedSecret)) {
      const fresh = generate();
      text = text.replace(assignment(name), (_line, start) => start + fresh);
      if (parseEnv(text)[name] === value)
        throw new Error(
          `${name} in .env is empty or a published placeholder, and its line could not be rewritten. Set it by hand.`,
        );
    } else continue;
    generated.push(name);
  }
  if (!/^\s*#?\s*KITHWIRE_OWNER_EMAIL\s*=/m.test(existing))
    appended += OWNER_HINT;
  const separator =
    appended === "" || text === "" || text.endsWith("\n") ? "" : "\n";
  return { generated, text: `${text}${separator}${appended}` };
}
