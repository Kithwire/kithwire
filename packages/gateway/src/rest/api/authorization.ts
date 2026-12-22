import { Context } from "effect";
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";
import type { ClientAction } from "@kithwire/chat-core";
import type { SessionPrincipal } from "../../auth/policy";
import { Forbidden, NotFound, Unauthorized } from "./rest-errors";

export class CurrentUser extends Context.Service<
  CurrentUser,
  SessionPrincipal
>()("@kithwire/gateway/rest/CurrentUser") {}

// What the user may do in the route's channel (in the application, on a route
// without one), as Authorization found when it allowed the request.
export class GrantedCapabilities extends Context.Service<
  GrantedCapabilities,
  ReadonlyArray<ClientAction>
>()("@kithwire/gateway/rest/GrantedCapabilities") {}

// The bearer token names a user with an active session.
export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentUser; requires: never }
>()("@kithwire/gateway/rest/Authentication", {
  security: { bearer: HttpApiSecurity.bearer },
  error: [Unauthorized],
}) {}

// Authentication, then the policy decision for the endpoint's action on the
// route's channel and message (rest/server/authorization-layer.ts).
export class Authorization extends HttpApiMiddleware.Service<
  Authorization,
  { provides: CurrentUser | GrantedCapabilities; requires: never }
>()("@kithwire/gateway/rest/Authorization", {
  security: { bearer: HttpApiSecurity.bearer },
  error: [Unauthorized, Forbidden, NotFound],
}) {}
