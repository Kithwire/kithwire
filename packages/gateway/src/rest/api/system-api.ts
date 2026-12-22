import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { BadRequest, NotReady, Unauthorized } from "./rest-errors";
import { NO_QUERY } from "./wire-schemas";

// Public: no Kithwire session. /metrics takes METRICS_BEARER_TOKEN when the
// deployment sets one.
export class SystemApi extends HttpApiGroup.make("system").add(
  // Liveness: the process serves HTTP. It says nothing about Postgres, so a
  // database outage does not make an orchestrator restart the gateway.
  HttpApiEndpoint.get("health", "/health", {
    query: NO_QUERY,
    success: Schema.Struct({ status: Schema.Literal("ok") }),
    error: BadRequest,
  }),
  // Readiness: both Postgres pools answer and every LISTEN lane is live.
  // 503 names what is not; route traffic only to gateways that answer 200.
  HttpApiEndpoint.get("ready", "/ready", {
    query: NO_QUERY,
    success: Schema.Struct({ status: Schema.Literal("ready") }),
    error: [BadRequest, NotReady],
  }),
  // The Prometheus text exposition format.
  HttpApiEndpoint.get("metrics", "/metrics", {
    query: NO_QUERY,
    success: Schema.String.pipe(
      HttpApiSchema.asText({ contentType: "text/plain" }),
    ),
    error: [BadRequest, Unauthorized],
  }),
) {}
