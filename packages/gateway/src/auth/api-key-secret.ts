import { createHash, randomBytes } from "node:crypto";

// `kithwire_sk_` and 32 random bytes in base64url. The fixed prefix
// lets secret scanners find leaked keys.
export const API_KEY_PREFIX = "kithwire_sk_";
const API_KEY_FORMAT = /^kithwire_sk_[A-Za-z0-9_-]{43}$/;
// Show three identifying characters after the fixed prefix.
export const API_KEY_DISPLAY_LENGTH = API_KEY_PREFIX.length + 3;

export const isApiKeyFormat = (credential: string): boolean =>
  API_KEY_FORMAT.test(credential);

// What is stored of a key: the SHA-256 of the whole key, in hex. 256 random
// bits need no salt or slow hash.
export const apiKeyHash = (secret: string): string =>
  createHash("sha256").update(secret, "utf8").digest("hex");

export interface ApiKeySecret {
  // Shown to its creator once, never stored or logged.
  readonly secret: string;
  readonly hash: string;
  readonly prefix: string;
}

export const generateApiKeySecret = (): ApiKeySecret => {
  const secret = API_KEY_PREFIX + randomBytes(32).toString("base64url");
  return {
    secret,
    hash: apiKeyHash(secret),
    prefix: secret.slice(0, API_KEY_DISPLAY_LENGTH),
  };
};
