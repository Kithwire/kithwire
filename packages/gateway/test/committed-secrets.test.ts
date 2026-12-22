import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { secretProblem } from "../src/auth/secret-rules";

// Nothing committed may be usable as a gateway secret. The deny-list in
// auth/secret-rules.ts is kept by hand, so a test that samples it cannot find
// what it omits; this one reads the repository instead. Every literal that is
// given to a guarded setting, or that code binds to a name saying "secret",
// "key", "token" or "password", must be one `secretProblem` refuses: too
// short, too uniform, or on the list. A fixture a test needs to be accepted is
// generated when the test runs, never written down.
//
// It is a scan, not a proof: it sees assignments and named literals, not a
// secret assembled from parts, named `x` or named as an id.

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

// Settings whose value the gateway judges with the secret rules, and the two
// Better Auth reads by itself in place of CONSOLE_AUTH_SECRET.
const GUARDED_SETTINGS = [
  "SESSION_SIGNING_KEYS",
  "CONSOLE_AUTH_SECRET",
  "METRICS_BEARER_TOKEN",
  "BETTER_AUTH_SECRETS",
  "BETTER_AUTH_SECRET",
];

// Generated files and data no person writes a secret into.
const GENERATED =
  /(^|\/)pnpm-lock\.yaml$|\.tsbuildinfo$|(^|\/)openapi\.json$|\/conformance\/|\/Resources\/[^/]+\.json$|\.pbxproj$|\.xcscheme$|\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|jar|keystore|mp4|mov|pdf)$/;

// Files in which a bare word after `=` or `:` is a value, not an expression.
const CONFIGURATION =
  /(^|\/)(\.env[^/]*|Dockerfile[^/]*)$|\.(env|ya?ml|sh|md|txt|toml|properties)$/;
const CODE =
  /\.(ts|tsx|js|jsx|mjs|cjs|kt|kts|swift|py|sh|ya?ml|toml|json|properties)$|(^|\/)(\.env[^/]*|Dockerfile[^/]*)$/;

// Public constants that only look like secrets.
const NOT_SECRETS = new Set([
  // The WebSocket handshake GUID (RFC 6455, section 1.3).
  "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
  // The webhook signature test vector published in docs/webhooks.md: a
  // receiver's secret, never a gateway setting.
  "whsec_dGVzdC1zZWNyZXQtZm9yLWRvY3M",
]);

const QUOTED = /(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
const SECRET_NAME = /secret|key|token|bearer|password|passwd|credential/i;
// An id is public, whatever it identifies: `KEY_ID`, `keyId`, `token_id`.
const IDENTIFIER_NAME = /[A-Za-z0-9_$]*(?:[a-z0-9]Id|_ID|_id)\b/g;
const namesSecret = (declaration: string) =>
  SECRET_NAME.test(declaration.replace(IDENTIFIER_NAME, ""));
// Hex, base64, base64url and dashed words: what a generated secret is made of.
const SECRET_ALPHABET = /^[A-Za-z0-9+/=_.~<>-]+$/;

const trackedFiles = (): ReadonlyArray<string> =>
  execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((file) => file !== "" && !GENERATED.test(file));

const readText = (file: string): string | undefined => {
  try {
    const text = readFileSync(join(ROOT, file), "utf8");
    return text.includes("\0") ? undefined : text;
  } catch {
    // A tracked file deleted in the working tree.
    return undefined;
  }
};

// The secrets a value holds: itself, or, for a signing-key document, every
// string inside it (the document is not a secret; its keys are).
const secretsIn = (value: string): ReadonlyArray<string> =>
  value.trimStart().startsWith("{")
    ? [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1] ?? "")
    : [value];

const isReference = (value: string) =>
  value.startsWith("$") || value.includes("${") || value.includes("$(");

// A path, a URL or a dotted name is not a secret, whatever the name it is
// bound to. Nor is an API key: it has its own format (`kithwire_sk_…`), the
// gateway keeps only its hash, and no setting takes one.
const isNotSecretShaped = (literal: string) =>
  !SECRET_ALPHABET.test(literal) ||
  literal.startsWith("kithwire_sk_") ||
  /^(\.{0,2}\/|@\/|[a-z][a-z0-9+.-]*:\/\/)/i.test(literal) ||
  /\/[^/]*\.[a-z0-9]{1,6}$/i.test(literal) ||
  /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/.test(literal);

interface Finding {
  readonly where: string;
  readonly what: string;
}

// Values given to a guarded setting, in any file: `NAME=value`,
// `NAME: value`, `"NAME": "value"`, `-e NAME=value`.
const GUARDED_ASSIGNMENT = new RegExp(
  `\\b(${GUARDED_SETTINGS.join("|")})\\b["'\`]?\\s*[:=]\\s*(.*)$`,
);

function assignedSecrets(file: string, text: string): Array<Finding> {
  return text.split("\n").flatMap((line, index) => {
    const [, name = "", rest = ""] = GUARDED_ASSIGNMENT.exec(line) ?? [];
    return assignedValue(file, rest)
      .flatMap(secretsIn)
      .filter(
        (value) => !isReference(value) && secretProblem(value) === undefined,
      )
      .map(() => ({
        where: `${file}:${index + 1}`,
        what: `a value the gateway would accept is assigned to ${name}`,
      }));
  });
}

// What follows the `=` or `:`: a quoted string anywhere; elsewhere than in
// code also a bare word, or a JSON document running to the end of its line.
const assignedValue = (file: string, rest: string): ReadonlyArray<string> => {
  const quoted = /^(["'`])((?:(?!\1)[^\\]|\\.)*)\1/.exec(rest);
  if (quoted) return [quoted[2] ?? ""];
  if (rest === "" || !CONFIGURATION.test(file)) return [];
  return [
    rest.startsWith("{")
      ? rest
      : (rest.split(/\s/)[0] ?? "").replace(/[`,;)|]+$/, ""),
  ];
};

// Literals in code that a declaration names as a secret: `const KEY = "…"`,
// `keys: { k1: "…" }`, `authSecret: Redacted.make("…")`, and the same built
// with `"…".repeat(n)`.
function namedSecrets(file: string, text: string): Array<Finding> {
  const lines = text.split("\n");
  return lines.flatMap((line, index) => [
    ...[...line.matchAll(QUOTED)]
      .filter(
        (match) =>
          isAcceptedSecret(literalOf(line, match)) &&
          namesSecret(declarationOf(lines, index, match.index ?? 0)),
      )
      .map(() => ({
        where: `${file}:${index + 1}`,
        what: "a literal the gateway would accept as a secret is committed under a secret's name",
      })),
    ...bareSecret(file, line, index),
  ]);
}

// The literal as the code builds it: `"…".repeat(n)` is n of them.
const literalOf = (line: string, match: RegExpMatchArray) => {
  const after = line.slice((match.index ?? 0) + match[0].length);
  const repeat = /^\.repeat\((\d+)\)/.exec(after);
  return (match[2] ?? "").repeat(repeat ? Number(repeat[1]) : 1);
};

const isAcceptedSecret = (literal: string) =>
  !NOT_SECRETS.has(literal) &&
  !isNotSecretShaped(literal) &&
  secretProblem(literal) === undefined;

// What the code says a literal is: its statement up to the literal, without
// other strings. A literal that starts its line belongs to the line above,
// and a module specifier is named by nothing.
const declarationOf = (
  lines: ReadonlyArray<string>,
  index: number,
  start: number,
) => {
  const before = (lines[index] ?? "").slice(0, start).replace(QUOTED, "");
  const declaration =
    before.trim() === ""
      ? (lines[index - 1] ?? "").replace(QUOTED, "")
      : before;
  return /\b(from|import|require)\s*\(?\s*$/.test(declaration)
    ? ""
    : declaration;
};

// A shell, env or YAML line needs no quotes: `export ROOT_PASSWORD=value`,
// `ROOT_PASSWORD: value`.
const UNQUOTED = /\b([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*([^\s"'`#]+)/g;
const UNQUOTED_VALUES = /(^|\/)\.env[^/]*$|\.(env|ya?ml|sh|properties)$/;

function bareSecret(file: string, line: string, index: number): Array<Finding> {
  if (!UNQUOTED_VALUES.test(file)) return [];
  return [...line.matchAll(UNQUOTED)].flatMap(([, name = "", value = ""]) =>
    namesSecret(name) &&
    !isReference(value) &&
    !isNotSecretShaped(value) &&
    secretProblem(value) === undefined
      ? [
          {
            where: `${file}:${index + 1}`,
            what: `a value the gateway would accept as a secret is assigned to ${name}`,
          },
        ]
      : [],
  );
}

const report = (findings: ReadonlyArray<Finding>) =>
  findings.map(({ where, what }) => `${where}: ${what}`);

describe("committed secrets", () => {
  const files = trackedFiles().flatMap((file) => {
    const text = readText(file);
    return text === undefined ? [] : [{ file, text }];
  });

  it("reads the repository", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        ".env.example",
        "deploy/.env.example",
        "deploy/docker-compose.yml",
        "docs/operations.md",
        ".github/workflows/ci.yml",
        "packages/gateway/test/helpers/gateway.ts",
      ]),
    );
  });

  it("gives no guarded setting a value the gateway would accept", () => {
    expect(
      report(files.flatMap(({ file, text }) => assignedSecrets(file, text))),
    ).toEqual([]);
  });

  it("names no accepted literal as a secret, key, token or password", () => {
    expect(
      report(
        files
          .filter(({ file }) => CODE.test(file))
          .flatMap(({ file, text }) => namedSecrets(file, text)),
      ),
    ).toEqual([]);
  });

  it("finds what it is meant to find", () => {
    const accepted = randomBytes(32).toString("hex");
    const keys = `{"active":"k1","keys":{"k1":"${accepted}"}}`;
    const found = (file: string, text: string) => [
      ...assignedSecrets(file, text),
      ...namedSecrets(file, text),
    ];
    // Each form a committed secret has taken, or could take.
    for (const [file, text] of [
      [".env.example", `CONSOLE_AUTH_SECRET=${accepted}`],
      [".env.example", `SESSION_SIGNING_KEYS='${keys}'`],
      ["docs/operations.md", `    METRICS_BEARER_TOKEN=${accepted}`],
      ["docs/console.md", `-e CONSOLE_AUTH_SECRET="${accepted}"`],
      ["deploy/docker-compose.yml", `      CONSOLE_AUTH_SECRET: ${accepted}`],
      [".github/workflows/ci.yml", `  SESSION_SIGNING_KEYS: '${keys}'`],
      ["test/a.test.ts", `const TOKEN = "${accepted}";`],
      ["test/a.test.ts", `const SIGNING_KEY =\n  "${accepted}";`],
      ["test/a.test.ts", `  keys: { test: "${accepted}" },`],
      ["test/a.test.ts", `  authSecret: Redacted.make("${accepted}"),`],
      ["test/a.test.ts", `const KEY = "a1b2c3d4e5f6g7h8".repeat(2);`],
      ["test/a.test.ts", `const VALID_KEY = "${accepted}";`],
      ["test/a.test.ts", `  keyId: "k1", key: "${accepted}",`],
      ["scripts/a.sh", `export RUSTFS_ROOT_PASSWORD='${accepted}'`],
      ["scripts/a.sh", `export RUSTFS_ROOT_PASSWORD=${accepted}`],
      [".github/workflows/ci.yml", `      RUSTFS_ROOT_PASSWORD: ${accepted}`],
    ] as const)
      expect(found(file, text), text).not.toEqual([]);
    // And what it must leave alone.
    for (const [file, text] of [
      [".env.example", "CONSOLE_AUTH_SECRET="],
      ["docs/operations.md", "CONSOLE_AUTH_SECRET=<openssl rand -hex 32>"],
      ["deploy/docker-compose.yml", "  X: ${CONSOLE_AUTH_SECRET:?Set it}"],
      ["test/a.test.ts", "const TOKEN = randomBytes(32).toString('hex');"],
      // An API key's id, a session's id: identifiers, not secrets.
      [
        "test/a.test.ts",
        'export const KEY_ID = "3c9e2b1a-4d5f-4e6a-9b7c-8d0e1f2a3b4c";',
      ],
      ["test/a.test.ts", '  tokenId: "3c9e2b1a-4d5f-4e6a-9b7c-8d0e1f2a3b4c",'],
      [
        "scripts/a.sh",
        "export API_KEY_ID=3c9e2b1a-4d5f-4e6a-9b7c-8d0e1f2a3b4c",
      ],
      [
        "test/a.test.ts",
        'import { signingKeys } from "../src/auth/keys-0123456789";',
      ],
      [
        "src/a.ts",
        'const apiKeyRoute = "/admin/v1/applications/default/api-keys";',
      ],
      [
        "src/a.ts",
        'const tokenSpan = Effect.fn("OperatorRepository.issueTokenByEmail");',
      ],
    ] as const)
      expect(found(file, text), text).toEqual([]);
  });
});
