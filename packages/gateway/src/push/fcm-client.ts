import { sign } from "node:crypto";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { GatewayConfig } from "../config";
import type { ServiceAccount } from "./credentials";
import type { FcmMessage } from "./notification";

// Firebase Cloud Messaging's HTTP v1 API, with the access tokens it takes:
// a service account signs a request for one (RFC 7523) and Google answers it.

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const JWT_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const ASSERTION_SECONDS = 3600;
// A cached token is replaced this long before Google stops taking it.
const EXPIRY_MARGIN_MS = 60_000;

// Why a push was not accepted, as an Operator sees it: a class, never a
// response body, a token or a key.
export const PUSH_ERRORS = [
  // Google refused the service account, or it may not send for its project.
  "credentials_refused",
  // The stored credentials do not open: their signing key is not configured.
  "credentials_unavailable",
  // The device registered with another Firebase project.
  "sender_mismatch",
  // The token is no longer a device's: the app was removed or reinstalled.
  "unregistered",
  // Firebase will never take this message.
  "rejected",
  "throttled",
  "unavailable",
  "connection_failed",
  "timeout",
] as const;
export type PushError = (typeof PUSH_ERRORS)[number];

export class PushRefused extends Schema.TaggedError<PushRefused>()(
  "PushRefused",
  {
    reason: Schema.Literals(PUSH_ERRORS),
    // How long Firebase asks to be left alone.
    retryAfterMs: Schema.NullOr(Schema.Number),
  },
) {}

export const refused = (
  reason: PushError,
  retryAfterMs: number | null = null,
) => new PushRefused({ reason, retryAfterMs });

export interface PushRequest {
  readonly applicationId: string;
  // The credentials' generation (sql/023): a token bought with replaced
  // credentials is not used again.
  readonly generation: number;
  readonly account: ServiceAccount;
  readonly message: FcmMessage;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const encoded = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const assertion = (account: ServiceAccount, audience: string, now: number) => {
  const issuedAt = Math.floor(now / 1000);
  const claims = `${encoded({ alg: "RS256", typ: "JWT" })}.${encoded({
    iss: account.clientEmail,
    scope: SCOPE,
    aud: audience,
    iat: issuedAt,
    exp: issuedAt + ASSERTION_SECONDS,
  })}`;
  const signature = sign("sha256", Buffer.from(claims), account.privateKey);
  return `${claims}.${signature.toString("base64url")}`;
};

// Seconds; the date form is not one Google sends.
const retryAfter = (header: string | null) =>
  header !== null && /^\d{1,6}$/.test(header) ? Number(header) * 1000 : null;

interface Answer {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly body: unknown;
}

const post = (
  url: string,
  headers: Readonly<Record<string, string>>,
  body: string,
): Effect.Effect<Answer, PushRefused> =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body,
        redirect: "error",
        signal,
      });
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined; // The status says enough.
      }
      return {
        status: response.status,
        retryAfterMs: retryAfter(response.headers.get("retry-after")),
        body: parsed,
      };
    },
    catch: () => refused("connection_failed"),
  });

const isBusy = (status: number) => status === 429 || status >= 500;
const busy = ({ status, retryAfterMs }: Answer) =>
  refused(status === 429 ? "throttled" : "unavailable", retryAfterMs);

// The FCM error code and the refused fields among an error's details.
const errorDetails = (body: unknown) => {
  const error = isRecord(body) ? body["error"] : undefined;
  const details = isRecord(error) ? error["details"] : undefined;
  let code: unknown;
  const fields: Array<unknown> = [];
  for (const detail of Array.isArray(details) ? details : []) {
    if (!isRecord(detail)) continue;
    code ??= detail["errorCode"];
    const violations = detail["fieldViolations"];
    for (const violation of Array.isArray(violations) ? violations : [])
      if (isRecord(violation)) fields.push(violation["field"]);
  }
  return { code, fields };
};

// A malformed token is the device's fault, and forgetting the device is right;
// any other invalid argument is the gateway's, and must not cost a device.
const sendFailure = (answer: Answer): PushRefused => {
  if (isBusy(answer.status)) return busy(answer);
  const { code, fields } = errorDetails(answer.body);
  if (code === "UNREGISTERED") return refused("unregistered");
  if (code === "SENDER_ID_MISMATCH") return refused("sender_mismatch");
  if (answer.status === 400)
    return refused(
      fields.includes("message.token") ? "unregistered" : "rejected",
    );
  return refused("credentials_refused");
};

interface AccessToken {
  readonly generation: number;
  readonly value: string;
  readonly expiresAt: number;
}

export class FcmClient extends Context.Service<
  FcmClient,
  {
    // Succeeds once Firebase has accepted the push. The caller bounds it in
    // time; interruption aborts the request.
    send(request: PushRequest): Effect.Effect<void, PushRefused>;
  }
>()("@kithwire/gateway/push/FcmClient") {
  static readonly layer = Layer.effect(
    FcmClient,
    Effect.gen(function* () {
      const { tokenUrl, fcmUrl } = (yield* GatewayConfig).pushEndpoints;
      // One per Application. Pushes that start together on an empty cache may
      // each ask for a token; the last answer is kept, and all of them work.
      const tokens = new Map<string, AccessToken>();

      const accessToken = Effect.fn("FcmClient.accessToken")(function* ({
        applicationId,
        generation,
        account,
      }: PushRequest) {
        const now = yield* Clock.currentTimeMillis;
        const cached = tokens.get(applicationId);
        if (cached?.generation === generation && cached.expiresAt > now)
          return cached.value;
        const answer = yield* post(
          tokenUrl,
          { "content-type": "application/x-www-form-urlencoded" },
          new URLSearchParams({
            grant_type: JWT_GRANT,
            assertion: assertion(account, tokenUrl, now),
          }).toString(),
        );
        if (isBusy(answer.status)) return yield* busy(answer);
        const body = isRecord(answer.body) ? answer.body : {};
        const { access_token: value, expires_in: seconds } = body;
        if (
          answer.status !== 200 ||
          typeof value !== "string" ||
          typeof seconds !== "number"
        )
          return yield* refused("credentials_refused");
        tokens.set(applicationId, {
          generation,
          value,
          expiresAt: now + seconds * 1000 - EXPIRY_MARGIN_MS,
        });
        return value;
      });

      return FcmClient.of({
        send: Effect.fn("FcmClient.send")(function* (request: PushRequest) {
          const token = yield* accessToken(request);
          const answer = yield* post(
            `${fcmUrl}/v1/projects/${request.account.projectId}/messages:send`,
            {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            JSON.stringify({ message: request.message }),
          );
          if (answer.status === 200) return;
          // Refused before its time: the next attempt asks for a new one.
          if (answer.status === 401) tokens.delete(request.applicationId);
          return yield* sendFailure(answer);
        }),
      });
    }),
  );
}
