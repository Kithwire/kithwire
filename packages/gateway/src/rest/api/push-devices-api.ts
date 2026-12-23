import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { PUSH_TOKEN_MAX, PushPlatform } from "../../db/push-devices";
import { Authentication } from "./authorization";
import { BadRequest, TooManyRequests } from "./rest-errors";
import { NO_QUERY } from "./wire-schemas";

// A registration token as Firebase gives it to an app: opaque, but always
// printable ASCII without spaces.
const Token = Schema.String.check(
  Schema.isPattern(new RegExp(`^[!-~]{1,${PUSH_TOKEN_MAX}}$`)),
);
const ok = Schema.Struct({ ok: Schema.Literal(true) });

// The devices the caller is pushed to (docs/push-notifications.md). A token
// is always in a body: URLs are logged on the way.
export class PushDevicesApi extends HttpApiGroup.make("pushDevices")
  .add(
    // Again at every sign-in and whenever Firebase replaces the token. The
    // device is the caller's until another User registers it, the caller's
    // session is revoked, or it is unregistered.
    HttpApiEndpoint.post("register", "/push/devices", {
      query: NO_QUERY,
      payload: Schema.Struct({ token: Token, platform: PushPlatform }),
      success: ok,
      error: [BadRequest, TooManyRequests],
    }),
    // Before signing out. A token that is not registered is no error.
    HttpApiEndpoint.post("unregister", "/push/devices/unregister", {
      query: NO_QUERY,
      payload: Schema.Struct({ token: Token }),
      success: ok,
      error: [BadRequest, TooManyRequests],
    }),
  )
  .middleware(Authentication) {}
