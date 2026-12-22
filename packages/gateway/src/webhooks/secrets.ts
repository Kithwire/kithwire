import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import type { SigningKeyObjects } from "../auth/keys";

// A webhook signing secret must be recoverable: the gateway signs every
// delivery with it. It is therefore not hashed like an API key but sealed
// with AES-256-GCM under a key derived (HKDF-SHA256) from one of the session
// signing keys, so a copy of the database alone cannot forge a delivery
//. The row stores the key's kid and the sealed text.

export const WEBHOOK_SECRET_PREFIX = "whsec_";
const SECRET_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_INFO = "kithwire/webhook-secret/v1";

export const generateWebhookSecret = (): string =>
  WEBHOOK_SECRET_PREFIX + randomBytes(SECRET_BYTES).toString("base64url");

export interface SealedSecret {
  readonly kid: string;
  readonly sealed: string;
}

const sealingKey = (keys: SigningKeyObjects, kid: string) => {
  const key = Object.hasOwn(keys.keys, kid) ? keys.keys[kid] : undefined;
  return key === undefined
    ? undefined
    : Buffer.from(
        hkdfSync("sha256", key, Buffer.alloc(0), KEY_INFO, SECRET_BYTES),
      );
};

// The endpoint id as associated data, in the one spelling Postgres prints: a
// request path may spell the same UUID in capitals.
const boundTo = (endpointId: string) =>
  Buffer.from(endpointId.toLowerCase(), "utf8");

// Seals under the active signing key. The endpoint id is authenticated with
// the secret, so a sealed value moved to another row does not open.
export const sealWebhookSecret = (
  keys: SigningKeyObjects,
  endpointId: string,
  secret: string,
): SealedSecret => {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(
    "aes-256-gcm",
    sealingKey(keys, keys.active)!,
    iv,
  );
  cipher.setAAD(boundTo(endpointId));
  const sealed = Buffer.concat([
    iv,
    cipher.update(secret, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { kid: keys.active, sealed: sealed.toString("base64url") };
};

// Undefined when the kid is no longer configured or the text does not open.
export const openWebhookSecret = (
  keys: SigningKeyObjects,
  endpointId: string,
  { kid, sealed }: SealedSecret,
): string | undefined => {
  const key = sealingKey(keys, kid);
  const bytes = Buffer.from(sealed, "base64url");
  if (key === undefined || bytes.length < IV_BYTES + TAG_BYTES)
    return undefined;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      bytes.subarray(0, IV_BYTES),
    );
    decipher.setAAD(boundTo(endpointId));
    decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
    return Buffer.concat([
      decipher.update(bytes.subarray(IV_BYTES, bytes.length - TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return undefined; // Tampered, or sealed for another endpoint.
  }
};
