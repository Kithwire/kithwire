import { logFailureCause } from "../../observability/failure-cause";
import { Cause, Effect } from "effect";
import { HttpRouter, HttpServerError, HttpServerResponse } from "effect/http";
import { HttpApiError } from "effect/http-api";

const errorResponse = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status });

const UNSUPPORTED_MEDIA_TYPE = 415;

// A request HttpApi refused to decode: which part, and where in it.
const describeDecodeFailure = ({
  kind,
  cause,
}: HttpApiError.HttpApiSchemaError) =>
  `${kind.toLowerCase()}: ${cause.message.replace(/\s*\n\s*/g, " ")}`;

// The body could not be read: cut off, or over the size limit.
const isUnreadableRequest = (defect: unknown) =>
  defect instanceof HttpServerError.HttpServerError &&
  defect.reason._tag === "RequestParseError";

// What the router itself fails with when no route matches the method and path
// (after trying GET for a HEAD request): a failure, not a defect.
const isRouteNotFound = (failure: unknown) =>
  HttpServerError.isHttpServerError(failure) &&
  failure.reason._tag === "RouteNotFound";

const respondToDefect = (defect: unknown) => {
  if (HttpApiError.HttpApiSchemaError.is(defect)) {
    return Effect.succeed(errorResponse(400, describeDecodeFailure(defect)));
  }
  // HttpServerError messages carry the request line, query string included,
  // and a query may hold a token: the cause is logged sanitized.
  if (isUnreadableRequest(defect)) {
    return logFailureCause("Request body rejected", Cause.die(defect)).pipe(
      Effect.as(errorResponse(400, "Request could not be read")),
    );
  }
  return logFailureCause("Request failed", Cause.die(defect), "Error").pipe(
    Effect.as(errorResponse(500, "Internal server error")),
  );
};

// The only place a response that is not a handler's own becomes
// `{ "error": "<message>" }`: a route that does not exist is a 404, what
// HttpApi could not decode is a 400, an unsupported content type is a 415, and
// a defect is a 500 that is logged with its cause. A catch-all route would
// match HEAD before the router falls back to the GET route, so the router's
// own `RouteNotFound` is answered here instead. The failures handlers declare
// are encoded by HttpApi itself (api/rest-errors.ts).
export const ErrorResponsesLayer = HttpRouter.middleware(
  (app) =>
    app.pipe(
      Effect.catchIf(isRouteNotFound, () =>
        Effect.succeed(errorResponse(404, "Route not found")),
      ),
      Effect.catchDefect(respondToDefect),
      Effect.map((response) =>
        response.status === UNSUPPORTED_MEDIA_TYPE
          ? errorResponse(UNSUPPORTED_MEDIA_TYPE, "Unsupported Media Type")
          : response,
      ),
    ),
  { global: true },
);
