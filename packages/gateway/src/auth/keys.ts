import { createSecretKey, type KeyObject } from "node:crypto";
import { Schema } from "effect";
import jwt from "jsonwebtoken";
import { isUuid } from "./identifiers";
import { KeyedRecord, SecretKey } from "./secret-json";
import type { SessionPrincipal } from "./policy";

// SESSION_SIGNING_KEYS: the active kid and every key by kid.
export const SigningKeys = Schema.Struct({
  active: Schema.String,
  keys: KeyedRecord((kid) => kid.length > 0, "is empty", SecretKey),
}).check(
  Schema.makeFilter(
    ({ active, keys }) =>
      Object.hasOwn(keys, active) || "must include the active kid's key",
  ),
);
export type SigningKeys = typeof SigningKeys.Type;

export interface SigningKeyObjects {
  readonly active: string;
  readonly keys: Readonly<Record<string, KeyObject>>;
}

// Compile only at the configuration boundary. jsonwebtoken skips its PEM
// parse and secret-key allocation when it receives an existing KeyObject.
export const compileSigningKeys = (keys: SigningKeys): SigningKeyObjects => ({
  active: keys.active,
  keys: Object.fromEntries(
    Object.entries(keys.keys).map(([kid, key]) => [
      kid,
      createSecretKey(Buffer.from(key, "utf8")),
    ]),
  ),
});

export function issueSessionToken(
  principal: SessionPrincipal,
  keys: SigningKeys | SigningKeyObjects,
  nowSeconds: number,
): string {
  return jwt.sign(
    {
      app: principal.applicationId,
      sid: principal.sessionId,
      sub: principal.userId,
      iat: nowSeconds,
      exp: Math.floor(principal.expiresAt / 1000),
    },
    keys.keys[keys.active]!,
    {
      algorithm: "HS256",
      keyid: keys.active,
      issuer: "kithwire",
      audience: "kithwire-client",
    },
  );
}

export function decodeSessionToken(
  token: string,
  keys: SigningKeyObjects,
  nowSeconds: number,
): SessionPrincipal | undefined {
  try {
    const kid: unknown = jwt.decode(token, { complete: true })?.header.kid;
    // A non-string kid would be coerced: ["k1"] names the key "k1".
    const key =
      typeof kid === "string" && Object.hasOwn(keys.keys, kid)
        ? keys.keys[kid]
        : undefined;
    if (!key) return undefined;
    const payload = jwt.verify(token, key, {
      algorithms: ["HS256"],
      issuer: "kithwire",
      audience: "kithwire-client",
      clockTimestamp: nowSeconds,
    }) as jwt.JwtPayload;
    // jsonwebtoken accepts an audience list that contains ours; Kithwire issues
    // exactly one issuer and audience, as strings.
    if (payload.iss !== "kithwire" || payload.aud !== "kithwire-client")
      return undefined;
    if (
      typeof payload.sub !== "string" ||
      typeof payload.app !== "string" ||
      typeof payload.sid !== "string" ||
      typeof payload.exp !== "number" ||
      typeof payload.iat !== "number"
    )
      return undefined;
    if (!isUuid(payload.sid)) return undefined;
    return {
      applicationId: payload.app,
      userId: payload.sub,
      sessionId: payload.sid,
      expiresAt: payload.exp * 1000,
    };
  } catch {
    return undefined;
  }
}
