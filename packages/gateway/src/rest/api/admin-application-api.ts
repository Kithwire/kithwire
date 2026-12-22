import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  ADMIN_APPLICATION_PATH,
  ADMIN_ERRORS,
  AdminApplicationId,
} from "./admin-api";
import { AdminAuthorization } from "./admin-authorization";
import { ApplicationName, ApplicationSummary } from "./admin-deployment-api";
import { NO_QUERY } from "./wire-schemas";

// sql/006: session lifetimes are positive and at most 30 days.
export const SESSION_TTL_MAX_SECONDS = 2_592_000;

const Lifetime = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: SESSION_TTL_MAX_SECONDS }),
);

// Absent fields are kept.
export const ApplicationChangesBody = Schema.Struct({
  name: Schema.optionalKey(ApplicationName),
  session_ttl_seconds: Schema.optionalKey(Lifetime),
  session_max_ttl_seconds: Schema.optionalKey(Lifetime),
}).check(Schema.isMinProperties(1));

// An Application's own settings (spec 2026-10-12-console); its policy has
// its own endpoints (rest/api/admin-api.ts).
export class AdminApplicationApi extends HttpApiGroup.make("application")
  .add(
    HttpApiEndpoint.get("get", ADMIN_APPLICATION_PATH, {
      params: { app: AdminApplicationId },
      query: NO_QUERY,
      success: ApplicationSummary,
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.patch("update", ADMIN_APPLICATION_PATH, {
      params: { app: AdminApplicationId },
      query: NO_QUERY,
      payload: ApplicationChangesBody,
      success: ApplicationSummary,
      error: ADMIN_ERRORS,
    }),
  )
  .middleware(AdminAuthorization) {}
