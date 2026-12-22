import { randomUUID } from "node:crypto";
import type { BetterAuthOptions } from "better-auth";

// Better Auth only proves who an Operator is: email and password,
// sessions in an HTTP-only cookie, set-password links. What an Operator may do
// is Kithwire's (operators.is_owner, operator_roles) and decided by
// adminDecision. Its tables are renamed operator_* and created by
// sql/014_operators.sql, never by Better Auth at runtime.

export const OPERATOR_AUTH_PATH = "/api/auth";

// The Console's session cookie is `<prefix>.session_token`, `__Secure-`
// prefixed when served over https.
export const OPERATOR_COOKIE_PREFIX = "kithwire-console";

// The client address Kithwire resolved for a request (client-address.ts), the
// only source Better Auth reads one from: its rate-limit key and a new
// session's ip_address. The route replaces any copy a client sends.
export const CLIENT_ADDRESS_HEADER = "x-kithwire-client-address";

// A set-password link is valid for a day and works once.
export const SET_PASSWORD_TTL_SECONDS = 24 * 60 * 60;

export interface OperatorAuthSettings {
  // The deployment's public URL (CONSOLE_PUBLIC_URL); undefined derives it
  // from each request.
  readonly baseUrl: string | undefined;
  readonly secret: string;
  readonly trustedOrigins: ReadonlyArray<string>;
  // Better Auth's own rate limits (ConsoleConfig.rateLimit).
  readonly rateLimit: boolean;
}

const timestamps = { createdAt: "created_at", updatedAt: "updated_at" };

// Everything but the database and the hooks (onPasswordReset included),
// which the layer adds; the Better Auth CLI generates the migration from
// these too.
export const operatorAuthOptions = ({
  baseUrl,
  secret,
  trustedOrigins,
  rateLimit,
}: OperatorAuthSettings) =>
  ({
    appName: "Kithwire Console",
    basePath: OPERATOR_AUTH_PATH,
    ...(baseUrl === undefined ? {} : { baseURL: baseUrl }),
    secret,
    trustedOrigins: [...trustedOrigins],
    // Better Auth's default rules, kept in memory per gateway process and
    // keyed by client address and path: sign-in, sign-up, change-password
    // and change-email 3 per 10 s; password-reset requests 3 per 60 s;
    // everything else 100 per 10 s. Better Auth enables them only under
    // NODE_ENV=production; Kithwire enables them wherever the Console runs.
    rateLimit: { enabled: rateLimit },
    emailAndPassword: {
      enabled: true,
      // Operators are created by the Deployment owner or at bootstrap.
      disableSignUp: true,
      resetPasswordTokenExpiresIn: SET_PASSWORD_TTL_SECONDS,
      revokeSessionsOnPasswordReset: true,
    },
    user: {
      modelName: "operators",
      fields: { emailVerified: "email_verified", ...timestamps },
    },
    session: {
      modelName: "operator_sessions",
      fields: {
        userId: "operator_id",
        expiresAt: "expires_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
        ...timestamps,
      },
    },
    account: {
      modelName: "operator_accounts",
      fields: {
        userId: "operator_id",
        accountId: "account_id",
        providerId: "provider_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        ...timestamps,
      },
    },
    verification: {
      modelName: "operator_verifications",
      fields: { expiresAt: "expires_at", ...timestamps },
      // A set-password token is stored only as a hash (set-password-token.ts).
      storeIdentifier: "hashed",
    },
    advanced: {
      cookiePrefix: OPERATOR_COOKIE_PREFIX,
      // Kithwire writes Operators too (bootstrap, invites): UUIDs as text.
      database: { generateId: () => randomUUID() },
      // Better Auth skips its origin check under test runners; Kithwire keeps it.
      disableOriginCheck: false,
      // Never a header a client controls: the address Kithwire resolved from
      // the TCP peer and trusted proxies. IPv6 clients share a /64 (Better
      // Auth's default ipv6Subnet).
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
    telemetry: { enabled: false },
    // Its console logger would bypass the JSON log; unexpected errors are
    // thrown to the gateway instead, which logs them sanitized.
    logger: { disabled: true },
    onAPIError: { throw: true },
  }) satisfies BetterAuthOptions;
