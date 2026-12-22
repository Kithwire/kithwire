import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { KEY_GRANTABLE_ACTIONS } from "../../auth/admin-actions";
import {
  ADMIN_APPLICATION_PATH,
  ADMIN_ERRORS,
  AdminApplicationId,
} from "./admin-api";
import { AdminAuthorization } from "./admin-authorization";
import { AdminPageQuery, adminPage } from "./admin-pages";
import { Conflict } from "./rest-errors";
import { NO_QUERY, text, Uuid } from "./wire-schemas";

export const API_KEY_NAME_MAX = 100;

// Only key-grantable actions: an owner-only or unknown action is a 400.
const Grants = Schema.Array(Schema.Literals(KEY_GRANTABLE_ACTIONS));

// An API key as the Admin API shows it: never its secret or hash.
export const ApiKeyBody = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  // The first 15 characters of the key, for recognising it.
  prefix: Schema.String,
  grants: Grants,
  created_at: Schema.Date,
  // Who created it: `operator:<id>` or `api_key:<id>`; null for the CLI.
  created_by: Schema.NullOr(Schema.String),
  expires_at: Schema.NullOr(Schema.Date),
  last_used_at: Schema.NullOr(Schema.Date),
  revoked_at: Schema.NullOr(Schema.Date),
});

// Creating or rolling a key answers its secret, this once.
export const ApiKeyWithSecret = Schema.Struct({
  ...ApiKeyBody.fields,
  secret: Schema.String,
});

const base = `${ADMIN_APPLICATION_PATH}/api-keys`;
const app = AdminApplicationId;
const keyParams = { app, keyId: Uuid };
const errors = [...ADMIN_ERRORS, Conflict];

// An Application's API keys; every endpoint needs api_keys.manage.
export class AdminApiKeysApi extends HttpApiGroup.make("apiKeys")
  .add(
    HttpApiEndpoint.get("list", base, {
      params: { app },
      query: AdminPageQuery,
      success: adminPage(ApiKeyBody),
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.post("create", base, {
      params: { app },
      query: NO_QUERY,
      payload: Schema.Struct({
        name: text(API_KEY_NAME_MAX),
        grants: Grants,
        expires_at: Schema.optionalKey(Schema.Date),
      }),
      success: ApiKeyWithSecret.pipe(HttpApiSchema.status(201)),
      error: errors,
    }),
    HttpApiEndpoint.patch("update", `${base}/:keyId`, {
      params: keyParams,
      query: NO_QUERY,
      payload: Schema.Struct({
        name: Schema.optionalKey(text(API_KEY_NAME_MAX)),
        grants: Schema.optionalKey(Grants),
      }).check(Schema.isMinProperties(1)),
      success: ApiKeyBody,
      error: errors,
    }),
    HttpApiEndpoint.post("roll", `${base}/:keyId/roll`, {
      params: keyParams,
      query: NO_QUERY,
      success: ApiKeyWithSecret,
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.delete("revoke", `${base}/:keyId`, {
      params: keyParams,
      query: NO_QUERY,
      error: ADMIN_ERRORS,
    }),
  )
  .middleware(AdminAuthorization) {}
