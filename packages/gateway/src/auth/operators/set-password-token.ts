import { createHash, randomBytes } from "node:crypto";

// A set-password link is Better Auth's password-reset token: an
// operator_verifications row whose identifier is `reset-password:<token>`
// and whose value is the Operator's id, consumed once by its
// POST /api/auth/reset-password, which also creates the credential account an
// Operator created without a password lacks. With storeIdentifier "hashed"
// (operator-auth-options.ts) the row holds the SHA-256 of that identifier,
// base64url without padding, so the database never holds a usable token.

export interface SetPasswordToken {
  // Shown once, in the link.
  readonly token: string;
  // What operator_verifications.identifier stores.
  readonly identifier: string;
}

export const setPasswordIdentifier = (token: string): string =>
  createHash("sha256").update(`reset-password:${token}`).digest("base64url");

export const generateSetPasswordToken = (): SetPasswordToken => {
  const token = randomBytes(32).toString("base64url");
  return { token, identifier: setPasswordIdentifier(token) };
};

// The link an Operator opens. The token is in the fragment, the one part of a
// URL a browser sends to no server: opening the link puts it in no access log
// (a TLS proxy in front of the gateway logs the path and query of every
// request) and in no `Referer`. The Console's set-password page reads it from
// `location.hash`, clears the address, and sends it only in the body of
// POST /api/auth/reset-password.
export const setPasswordUrl = (origin: string, token: string): string =>
  `${origin}/console/set-password/#token=${encodeURIComponent(token)}`;

// The origin links point at: CONSOLE_PUBLIC_URL, or the gateway on localhost.
export const setPasswordOrigin = (
  publicUrl: string | undefined,
  port: number,
): string => publicUrl ?? `http://localhost:${port}`;
