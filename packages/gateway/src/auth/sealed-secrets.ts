import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import type { SigningKeyObjects } from "./keys";

// Secrets the gateway must be able to use again: a webhook's signing secret, a
// Firebase private key. They cannot be hashed like an API key, so they are
// sealed with AES-256-GCM under a key derived (HKDF-SHA256) from one of the
// session signing keys: a copy of the database alone opens none of them. A row
// stores the key's kid and the sealed text.

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface SealedSecret {
  readonly kid: string;
  readonly sealed: string;
}

// One kind of secret. `info` separates its derived keys from every other
// kind's; `owner` names the row a secret belongs to and is authenticated with
// it, so a sealed value moved to another row does not open.
export interface SecretSealer {
  // Seals under the active signing key.
  seal(keys: SigningKeyObjects, owner: string, secret: string): SealedSecret;
  // Undefined when the kid is no longer configured or the text does not open.
  open(
    keys: SigningKeyObjects,
    owner: string,
    sealed: SealedSecret,
  ): string | undefined;
}

export const secretSealer = (info: string): SecretSealer => {
  const sealingKey = (keys: SigningKeyObjects, kid: string) => {
    const key = Object.hasOwn(keys.keys, kid) ? keys.keys[kid] : undefined;
    return key === undefined
      ? undefined
      : Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), info, KEY_BYTES));
  };
  return {
    seal: (keys, owner, secret) => {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(
        "aes-256-gcm",
        sealingKey(keys, keys.active)!,
        iv,
      );
      cipher.setAAD(Buffer.from(owner, "utf8"));
      const sealed = Buffer.concat([
        iv,
        cipher.update(secret, "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      return { kid: keys.active, sealed: sealed.toString("base64url") };
    },
    open: (keys, owner, { kid, sealed }) => {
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
        decipher.setAAD(Buffer.from(owner, "utf8"));
        decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
        return Buffer.concat([
          decipher.update(bytes.subarray(IV_BYTES, bytes.length - TAG_BYTES)),
          decipher.final(),
        ]).toString("utf8");
      } catch {
        return undefined; // Tampered, or sealed for another row.
      }
    },
  };
};
