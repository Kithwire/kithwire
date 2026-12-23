import { randomBytes } from "node:crypto";
import type { SigningKeyObjects } from "../auth/keys";
import { type SealedSecret, secretSealer } from "../auth/sealed-secrets";

export type { SealedSecret } from "../auth/sealed-secrets";

// A webhook signing secret must be recoverable: the gateway signs every
// delivery with it. It is therefore sealed, not hashed like an API key
// (auth/sealed-secrets.ts).

export const WEBHOOK_SECRET_PREFIX = "whsec_";
const SECRET_BYTES = 32;

const sealer = secretSealer("kithwire/webhook-secret/v1");

export const generateWebhookSecret = (): string =>
  WEBHOOK_SECRET_PREFIX + randomBytes(SECRET_BYTES).toString("base64url");

// The endpoint id in the one spelling Postgres prints: a request path may
// spell the same UUID in capitals.
export const sealWebhookSecret = (
  keys: SigningKeyObjects,
  endpointId: string,
  secret: string,
): SealedSecret => sealer.seal(keys, endpointId.toLowerCase(), secret);

// Undefined when the kid is no longer configured or the text does not open.
export const openWebhookSecret = (
  keys: SigningKeyObjects,
  endpointId: string,
  sealed: SealedSecret,
): string | undefined => sealer.open(keys, endpointId.toLowerCase(), sealed);
