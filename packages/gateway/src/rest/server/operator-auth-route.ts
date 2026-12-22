import { Effect, Layer, Option } from "effect";
import {
  Headers,
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import {
  type AddressRange,
  resolveClientAddress,
} from "../../auth/operators/client-address";
import { OperatorAuth } from "../../auth/operators/operator-auth";
import {
  CLIENT_ADDRESS_HEADER,
  OPERATOR_AUTH_PATH,
} from "../../auth/operators/operator-auth-options";
import { GatewayConfig } from "../../config";

// Better Auth's routes, beside HttpApi: no HttpApi endpoint
// matches /api/auth, so HttpApi never decodes these bodies. The CORS,
// request-id and error middlewares of every route still apply. Better Auth
// only reads its own cookie; the Authorization header is dropped so a Kithwire
// Session or API key never reaches it. With the Console disabled the route
// does not exist.

// Better Auth's GET form of a reset link carries the token in its path, which
// the request log records. Kithwire's links go to the Console, which posts the
// token in a body, so that form is refused, unlogged.
const TOKEN_IN_PATH = `${OPERATOR_AUTH_PATH}/reset-password/`;

const refuseTokenInPath = Effect.as(
  HttpMiddleware.withLoggerDisabled(Effect.void),
  HttpServerResponse.jsonUnsafe({ error: "Route not found" }, { status: 404 }),
);

const BODILESS = new Set(["GET", "HEAD", "OPTIONS"]);

// Better Auth's only source of a client address (rate limits, session
// ip_address): the one Kithwire resolves from the TCP peer, past trusted
// proxies. A client's own copy of the header never reaches it; without a
// peer address there is none.
const withClientAddress = (
  request: HttpServerRequest.HttpServerRequest,
  trustedProxies: ReadonlyArray<AddressRange>,
) => {
  const headers = Headers.removeMany(request.headers, [
    "authorization",
    CLIENT_ADDRESS_HEADER,
  ]);
  const client = resolveClientAddress(
    Option.getOrUndefined(request.remoteAddress),
    request.headers["x-forwarded-for"],
    trustedProxies,
  );
  return client === undefined
    ? headers
    : Headers.set(headers, CLIENT_ADDRESS_HEADER, client);
};

// The request as Better Auth reads it: the body read whole, within the
// gateway's MaxBodySize (a larger one is a 400, as on every route), no
// Authorization header, and the client address Kithwire resolved.
const toBoundedWebRequest = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  trustedProxies: ReadonlyArray<AddressRange>,
) {
  const url = HttpServerRequest.toURL(request);
  if (Option.isNone(url))
    return yield* Effect.die(new Error("Unparseable request URL"));
  const body = BODILESS.has(request.method)
    ? undefined
    : yield* Effect.orDie(request.arrayBuffer);
  return new Request(url.value, {
    method: request.method,
    headers: withClientAddress(request, trustedProxies),
    ...(body === undefined ? {} : { body }),
  });
});

export const OperatorAuthRoute = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* OperatorAuth;
    const { console: settings } = yield* GatewayConfig;
    if (!auth.enabled || !settings.enabled) return Layer.empty;
    return HttpRouter.add(
      "*",
      `${OPERATOR_AUTH_PATH}/*`,
      Effect.fn("OperatorAuth.route")(function* (
        request: HttpServerRequest.HttpServerRequest,
      ) {
        if (request.url.startsWith(TOKEN_IN_PATH))
          return yield* refuseTokenInPath;
        return HttpServerResponse.fromWeb(
          yield* auth.handle(
            yield* toBoundedWebRequest(request, settings.trustedProxies),
          ),
        );
      }),
    );
  }),
);
