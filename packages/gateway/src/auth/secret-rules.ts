// What every secret an operator writes for Kithwire must be: each key of
// SESSION_SIGNING_KEYS, CONSOLE_AUTH_SECRET and METRICS_BEARER_TOKEN. The
// gateway refuses to start on a value these rules refuse, and
// `node scripts/dev-credentials.mjs --check` reports it the same way. Kept
// free of imports so setup scripts can apply the rules before any package is
// built.
//
// The rules are exact, not an entropy estimate:
//   1. at least MIN_SECRET_BYTES bytes of UTF-8;
//   2. at least MIN_DISTINCT_CHARACTERS different characters. A repeated
//      character or a short repeated pattern fails; `openssl rand -hex 32`
//      falls below 8 of its 16 symbols less than once in 10^18 times;
//   3. no value this repository has published (PUBLISHED_SECRETS), in any
//      letter case and wherever in the secret it stands.
// They catch a copied template and a keyboard-mash stand-in. They do not prove
// a secret is random: generate it (`openssl rand -hex 32`).

export const MIN_SECRET_BYTES = 32;
export const MIN_DISTINCT_CHARACTERS = 8;

// Every secret value the repository has shipped in a template, a Compose
// default, a workflow or a test fixture: all public (they stay in its
// history), so none is a secret. Never remove an entry.
//
// The list is a record of the past, not the guard against the next one:
// nothing may be added to the repository that these rules accept.
// test/committed-secrets.test.ts reads every tracked file and fails on a
// literal given to a guarded setting, or named as a secret, that passes; tests
// generate the secrets they need when they run.
export const PUBLISHED_SECRETS: ReadonlyArray<string> = [
  // .env.example, for JWT_SECRET, SESSION_SIGNING_KEYS and CONSOLE_AUTH_SECRET.
  "<generate-with-openssl-rand-hex-32>",
  // The first .env.example.
  "dev-secret-change-in-production",
  // docker-compose.yml's former JWT_SECRET fallback.
  "local-compose-secret-change-before-deployment",
  // Match shared fixture suffixes so template/test fixtures stay blocked.
  // Workflow and Compose regression fixtures.
  "ci-only-secret-for-disposable-test-database",
  "ci-native-only-disposable-secret-46",
  "-compose-disposable-fixture-secret",
  "-compose-disposable-fixture-signing-key",
  "-compose-disposable-fixture-console-secret",
  "-disposable-network-fixture-signing-key",
  "-disposable-network-fixture-console-secret",
  // The gateway's test fixtures (test/helpers).
  "-test-signing-key-0123456789abcdef",
  "-test-console-auth-secret-0123456789",
  // Fixtures tests held until they generated their secrets at run time: the
  // literals, and the short patterns some were repeated from.
  "-property-signing-key-0123456789abcdef",
  "another-property-signing-key-0123456789abcd",
  "metrics-0123456789abcdef0123456789",
  "metrics-fixture-0123456789abcdefghij",
  "fixture-signing-key-not-deployed-anywhere",
  "-disposable-network-fixture-secret",
  "0123456789abcdef0123456789abcdef",
  "fedcba9876543210fedcba9876543210",
  "benchmark-only-keybenchmark-only-key",
];

export const isPublishedSecret = (secret: string): boolean => {
  const text = secret.toLowerCase();
  return PUBLISHED_SECRETS.some((published) => text.includes(published));
};

const GENERATE = "generate one with `openssl rand -hex 32`";

// What is wrong with the secret, without its text; undefined when it passes.
export const secretProblem = (secret: string): string | undefined => {
  if (isPublishedSecret(secret))
    return `is a placeholder published in the Kithwire repository, not a secret: ${GENERATE}`;
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES)
    return `must be at least ${MIN_SECRET_BYTES} bytes`;
  if (new Set(secret).size < MIN_DISTINCT_CHARACTERS)
    return `must contain at least ${MIN_DISTINCT_CHARACTERS} different characters: ${GENERATE}`;
  return undefined;
};

// For a secret that may be left out (METRICS_BEARER_TOKEN): unset and empty
// both mean "none", and anything else follows the rules.
export const optionalSecretProblem = (
  secret: string | undefined,
): string | undefined =>
  secret === undefined || secret === "" ? undefined : secretProblem(secret);
