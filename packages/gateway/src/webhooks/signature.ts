import { createHmac } from "node:crypto";

export const SIGNATURE_HEADER = "x-kithwire-signature";
export const EVENT_ID_HEADER = "x-kithwire-event-id";
export const EVENT_TYPE_HEADER = "x-kithwire-event-type";
export const ATTEMPT_HEADER = "x-kithwire-delivery-attempt";

// `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. The
// timestamp is signed with the body, so a receiver can refuse a replayed
// delivery by its age (docs/webhooks.md).
export const signatureHeader = (
  secret: string,
  timestampSeconds: number,
  body: string,
): string => {
  const mac = createHmac("sha256", secret)
    .update(`${timestampSeconds}.${body}`)
    .digest("hex");
  return `t=${timestampSeconds},v1=${mac}`;
};
