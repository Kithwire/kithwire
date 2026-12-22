// `@kithwire/server/webhooks`: checks that a request came from Kithwire
// (docs/webhooks.md, "Verifying the signature"). No dependencies and no Node
// modules: Web Crypto and TextEncoder only, so it runs on Node 20+, Bun, Deno
// and edge runtimes alike.
import { constantTimeEqual } from "./constant-time";
import { epochMillisOf } from "./timestamps";
import type { TimestampInput } from "./types";

/** Request headers Kithwire sets on every delivery, lower-cased. */
export const WEBHOOK_SIGNATURE_HEADER = "x-kithwire-signature";
export const WEBHOOK_EVENT_ID_HEADER = "x-kithwire-event-id";
export const WEBHOOK_EVENT_TYPE_HEADER = "x-kithwire-event-type";
export const WEBHOOK_ATTEMPT_HEADER = "x-kithwire-delivery-attempt";

/** How old, or how far ahead, a signature's timestamp may be by default. */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

export interface WebhookSignatureCheck {
  /** The endpoint's signing secret, as shown at creation or roll. */
  secret: string;
  /** The `X-Kithwire-Signature` request header. */
  header: string | null | undefined;
  /** The request body exactly as it arrived: verify before parsing it. */
  body: string | Uint8Array;
  /** The receiver's clock; defaults to now. */
  now?: TimestampInput;
  /** Default 300. A negative or non-finite value is a TypeError. */
  toleranceSeconds?: number;
}

/**
 * The most `v1` signatures one header may carry: each is compared, so a
 * header with more is refused rather than compared at the sender's choosing.
 */
export const WEBHOOK_SIGNATURES_MAX = 4;

const SIGNATURE = /^t=(\d{1,15})((?:,v1=[0-9a-f]{64})+)$/;
const encoder = new TextEncoder();

/**
 * True when `header` is `t=<unix seconds>,v1=<hex>[,v1=<hex>…]` with at
 * most {@link WEBHOOK_SIGNATURES_MAX} signatures, one of which is
 * `HMAC-SHA256(secret, "<t>.<body>")`, and `t` is within `toleranceSeconds`
 * of `now`. Kithwire sends one signature today; accepting any of several lets a
 * sender sign with more than one secret without breaking receivers. A header
 * that does not parse verifies nothing; every signature is compared, each in
 * constant time.
 */
export async function verifyWebhookSignature({
  secret,
  header,
  body,
  now = Date.now(),
  toleranceSeconds = DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
}: WebhookSignatureCheck): Promise<boolean> {
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0)
    throw new TypeError(
      "Kithwire webhooks: toleranceSeconds must be a non-negative number",
    );
  const nowSeconds = epochMillisOf(now, "now") / 1000;
  const match = SIGNATURE.exec(header ?? "");
  if (!match) return false;
  const [, timestamp = "", list = ""] = match;
  // ",v1=<hex>" repeated: after the split, each entry is "v1=<hex>".
  const given = list.split(",").slice(1);
  if (given.length > WEBHOOK_SIGNATURES_MAX) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) return false;
  const expected = await hmacSha256(secret, signedPayload(timestamp, body));
  let matched = false;
  for (const candidate of given)
    if (constantTimeEqual(expected, hexBytes(candidate.slice(3))))
      matched = true;
  return matched;
}

/** `"<t>."` followed by the body's bytes, as the gateway signs them. */
function signedPayload(
  timestamp: string,
  body: string | Uint8Array,
): Uint8Array<ArrayBuffer> {
  const prefix = encoder.encode(`${timestamp}.`);
  const bytes = typeof body === "string" ? encoder.encode(body) : body;
  const payload = new Uint8Array(prefix.length + bytes.length);
  payload.set(prefix);
  payload.set(bytes, prefix.length);
  return payload;
}

async function hmacSha256(
  secret: string,
  payload: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, payload));
}

const hexBytes = (hex: string): Uint8Array => {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
};
