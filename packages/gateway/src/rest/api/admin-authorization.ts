import { Context } from "effect";
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";
import type { AdminActor, OperatorActor } from "../../auth/admin-access";
import type { ApplicationRow } from "../../db/identities";
import { BadRequest, Forbidden, NotFound, Unauthorized } from "./rest-errors";

// Who an Admin API request acts as, and the Application of its path.
export class CurrentAdmin extends Context.Service<
  CurrentAdmin,
  { readonly actor: AdminActor; readonly application: ApplicationRow }
>()("@kithwire/gateway/rest/CurrentAdmin") {}

// The Operator a deployment-level request acts as.
export class CurrentOperator extends Context.Service<
  CurrentOperator,
  { readonly actor: OperatorActor }
>()("@kithwire/gateway/rest/CurrentOperator") {}

// Both middlewares accept an API key's bearer secret or, when the Console is
// enabled, a Console session cookie (never both), then decide the endpoint's
// catalog action (rest/server/admin-authorization-layer.ts). Only the bearer
// scheme is declared: the cookie is Better Auth's, read from the request.

// Application level: the path's Application and the action on it.
export class AdminAuthorization extends HttpApiMiddleware.Service<
  AdminAuthorization,
  { provides: CurrentAdmin; requires: never }
>()("@kithwire/gateway/rest/AdminAuthorization", {
  security: { bearer: HttpApiSecurity.bearer },
  error: [BadRequest, Unauthorized, Forbidden, NotFound],
}) {}

// Deployment level: Operators only; an API key is refused with 403.
export class DeploymentAuthorization extends HttpApiMiddleware.Service<
  DeploymentAuthorization,
  { provides: CurrentOperator; requires: never }
>()("@kithwire/gateway/rest/DeploymentAuthorization", {
  security: { bearer: HttpApiSecurity.bearer },
  error: [BadRequest, Unauthorized, Forbidden],
}) {}
