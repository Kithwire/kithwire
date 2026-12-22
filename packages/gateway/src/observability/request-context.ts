import { randomUUID } from "node:crypto";
import { Clock, Effect, Redacted } from "effect";
import {
  Headers,
  HttpMiddleware,
  HttpServerRequest,
  type HttpServerResponse,
} from "effect/http";
import { decodeSessionToken } from "../auth/keys";
import { GatewayConfig } from "../config";

// caps request ids at 128 characters.
const MAX_REQUEST_ID_LENGTH = 128;

// The caller's X-Request-Id, cut to length, or a new id.
const requestIdOf = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.sync(
    () =>
      request.headers["x-request-id"]?.slice(0, MAX_REQUEST_ID_LENGTH) ||
      randomUUID(),
  );

// Annotates the request's logs with its id and user, and hands the request on
// with that id in X-Request-Id, so the Admin API audit records the same one.
export const withRequestContext = <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const config = yield* GatewayConfig;
    const requestId = yield* requestIdOf(request);
    const token = request.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    const principal = token
      ? decodeSessionToken(
          token,
          Redacted.value(config.signingKeys),
          Math.floor((yield* Clock.currentTimeMillis) / 1000),
        )
      : undefined;
    return yield* HttpMiddleware.logger(app).pipe(
      Effect.annotateLogs({
        requestId,
        userId: principal?.userId ?? null,
        applicationId: principal?.applicationId ?? null,
      }),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        request.modify({
          headers: Headers.set(request.headers, "x-request-id", requestId),
        }),
      ),
    );
  });
