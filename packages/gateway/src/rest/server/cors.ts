import { Effect } from "effect";
import {
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  type HttpServerResponse,
} from "effect/http";
import { GatewayConfig } from "../../config";
import { OPERATOR_AUTH_PATH } from "../../auth/operators/operator-auth-options";

// The methods the SDK's HTTP client sends to the gateway
// (packages/core/src/client/http.ts). Not PUT: its only use is the presigned
// upload, which goes to object storage, not here.
const ALLOWED_METHODS = ["GET", "HEAD", "POST", "PATCH", "DELETE"];
// The Console also replaces policies and users.
const CONSOLE_METHODS = [...ALLOWED_METHODS, "PUT"];

// Where a Console session cookie is a credential.
const isConsoleSurface = (url: string) =>
  ["/admin/v1", OPERATOR_AUTH_PATH].some(
    (prefix) =>
      url === prefix ||
      url.startsWith(`${prefix}/`) ||
      url.startsWith(`${prefix}?`),
  );

// `corsOrigins` is true (any origin, reflected) or an allowlist; a request
// without an Origin header is not a cross-origin one. The Admin API and
// /api/auth answer credentialed requests from the Console's trusted origins
// only, whatever CORS_ORIGINS says: a Console session is an ambient cookie.
export const CorsLayer = HttpRouter.middleware(
  Effect.map(GatewayConfig, ({ corsOrigins, console }) => {
    const client = HttpMiddleware.cors({
      allowedOrigins: (origin) =>
        corsOrigins === true ? Boolean(origin) : corsOrigins.includes(origin),
      allowedMethods: ALLOWED_METHODS,
      credentials: true,
    });
    const trusted = console.enabled ? console.trustedOrigins : [];
    const consoleCors = HttpMiddleware.cors({
      allowedOrigins: (origin) => trusted.includes(origin),
      allowedMethods: CONSOLE_METHODS,
      credentials: true,
    });
    return <E, R>(
      app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    ) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        isConsoleSurface(request.url) ? consoleCors(app) : client(app),
      );
  }),
  { global: true },
);
