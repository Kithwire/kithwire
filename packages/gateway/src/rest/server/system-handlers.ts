import { createHash, timingSafeEqual } from "node:crypto";
import { Effect, Redacted } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { GatewayConfig } from "../../config";
import { Metrics } from "../../observability/metrics";
import { RestApi } from "../api/api";
import { NotReady, Unauthorized } from "../api/rest-errors";
import { makeReadiness } from "./readiness";

const sha256 = (text: string) => createHash("sha256").update(text).digest();

// Compared as digests: equal lengths for timingSafeEqual, whatever the
// caller sent, and no early exit on the first differing byte.
const isBearer = (authorization: string | undefined, token: string) =>
  authorization !== undefined &&
  timingSafeEqual(sha256(authorization), sha256(`Bearer ${token}`));

export const SystemHandlers = HttpApiBuilder.group(
  RestApi,
  "system",
  Effect.fn("SystemHandlers")(function* (handlers) {
    const { registry } = yield* Metrics;
    const { metricsBearerToken } = yield* GatewayConfig;
    const readiness = yield* makeReadiness;

    // Open unless METRICS_BEARER_TOKEN is set: then only its bearer reads.
    const metricsAllowed = Effect.gen(function* () {
      if (metricsBearerToken === undefined) return;
      const { headers } = yield* HttpServerRequest.HttpServerRequest;
      if (
        !isBearer(headers["authorization"], Redacted.value(metricsBearerToken))
      )
        return yield* new Unauthorized({ error: "Metrics token required" });
    });

    return handlers
      .handle("health", () => Effect.succeed({ status: "ok" as const }))
      .handle("ready", () =>
        Effect.flatMap(readiness, (failing) =>
          failing.length === 0
            ? Effect.succeed({ status: "ready" as const })
            : Effect.fail(
                new NotReady({
                  error: `Not ready: ${failing.join(", ")}`,
                  failing,
                }),
              ),
        ),
      )
      .handle("metrics", () =>
        Effect.andThen(
          metricsAllowed,
          Effect.map(
            Effect.promise(() => registry.metrics()),
            (text) =>
              HttpServerResponse.text(text, {
                contentType: registry.contentType,
              }),
          ),
        ),
      );
  }),
);
