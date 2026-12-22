import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Authentication } from "./authorization";
import { BadRequest } from "./rest-errors";
import { NO_QUERY } from "./wire-schemas";
export class SessionApi extends HttpApiGroup.make("session")
  .add(
    HttpApiEndpoint.get("get", "/session", {
      query: NO_QUERY,
      success: Schema.Struct({
        application_id: Schema.String,
        user_id: Schema.String,
        session_id: Schema.String,
        expires_at: Schema.Int,
      }),
      error: BadRequest,
    }),
  )
  .middleware(Authentication) {}
