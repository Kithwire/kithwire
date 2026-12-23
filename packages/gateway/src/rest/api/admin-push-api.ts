import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { PushPlatform } from "../../db/push-devices";
import { SERVICE_ACCOUNT_MAX } from "../../push/credentials";
import {
  ADMIN_APPLICATION_PATH,
  ADMIN_ERRORS,
  AdminApplicationId,
} from "./admin-api";
import { AdminAuthorization } from "./admin-authorization";
import { NO_QUERY, text } from "./wire-schemas";

// An Application's push configuration as the Admin API shows it: which
// service account sends, never its private key.
export const PushConfigBody = Schema.Struct({
  project_id: Schema.String,
  client_email: Schema.String,
  enabled: Schema.Boolean,
  // Message text and the names of Channels and senders are sent only when
  // true; setting it needs `messages.read` as well as `push.manage`.
  include_content: Schema.Boolean,
  // Who changed it last: `operator:<id>` or `api_key:<id>`.
  updated_by: Schema.NullOr(Schema.String),
  created_at: Schema.Date,
  updated_at: Schema.Date,
  // When Firebase last accepted a push, to within a minute.
  last_sent_at: Schema.NullOr(Schema.Date),
  // Why the last push that failed did: a class such as `credentials_refused`.
  // Null once a later push is accepted.
  last_error: Schema.NullOr(Schema.String),
  last_error_at: Schema.NullOr(Schema.Date),
});

export const PushStatusBody = Schema.Struct({
  // Null until credentials are saved.
  config: Schema.NullOr(PushConfigBody),
  // The registered devices of the Application's Users.
  devices: Schema.Int,
});

export const PushTestBody = Schema.Struct({
  // One for each device the User is reached on, newest first; none when the
  // User has not registered one.
  devices: Schema.Array(
    Schema.Struct({
      platform: PushPlatform,
      // Null when Firebase accepted the notification.
      error: Schema.NullOr(Schema.String),
    }),
  ),
});

const path = `${ADMIN_APPLICATION_PATH}/push`;
const params = { app: AdminApplicationId };

// An Application's Firebase credentials and push settings
// (docs/push-notifications.md); every endpoint needs `push.manage`.
export class AdminPushApi extends HttpApiGroup.make("push")
  .add(
    HttpApiEndpoint.get("get", path, {
      params,
      query: NO_QUERY,
      success: PushStatusBody,
      error: ADMIN_ERRORS,
    }),
    // Creates the configuration, which takes `service_account`, or changes
    // it: a field left out keeps its value.
    HttpApiEndpoint.put("save", path, {
      params,
      query: NO_QUERY,
      payload: Schema.Struct({
        // The service account key file Firebase downloads, as its text.
        service_account: Schema.optionalKey(text(SERVICE_ACCOUNT_MAX)),
        enabled: Schema.optionalKey(Schema.Boolean),
        include_content: Schema.optionalKey(Schema.Boolean),
      }).check(Schema.isMinProperties(1)),
      success: PushStatusBody,
      error: ADMIN_ERRORS,
    }),
    // Deletes the credentials. Devices stay registered.
    HttpApiEndpoint.delete("remove", path, {
      params,
      query: NO_QUERY,
      error: ADMIN_ERRORS,
    }),
    // Sends a test notification to each device of one User now, online or
    // not, and says what Firebase answered.
    HttpApiEndpoint.post("test", `${path}/test`, {
      params,
      query: NO_QUERY,
      payload: Schema.Struct({ user_id: text(128) }),
      success: PushTestBody,
      error: ADMIN_ERRORS,
    }),
  )
  .middleware(AdminAuthorization) {}
