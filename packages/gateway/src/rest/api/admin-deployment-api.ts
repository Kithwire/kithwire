import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { OPERATOR_ROLES } from "../../auth/admin-actions";
import { OPERATOR_EMAIL } from "../../auth/identifiers";
import { AuditEventRow } from "../../db/admin-audit-log";
import { AdminApplicationId } from "./admin-api";
import { AuditEventsQuery } from "./admin-content-api";
import { DeploymentAuthorization } from "./admin-authorization";
import { AdminPageQuery, adminPage } from "./admin-pages";
import {
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  Unauthorized,
} from "./rest-errors";
import { NO_QUERY, text, Uuid } from "./wire-schemas";

export const OPERATOR_NAME_MAX = 200;
export const APPLICATION_NAME_MAX = 200;
export const ApplicationName = text(APPLICATION_NAME_MAX);
const OPERATOR_EMAIL_MAX = 254;
// Far more Applications than one deployment is expected to hold.
const OPERATOR_ROLES_MAX = 1000;

export const OperatorRoleBody = Schema.Struct({
  application_id: Schema.String,
  role: Schema.Literals(OPERATOR_ROLES),
  content_read: Schema.Boolean,
});

// A role as a request names it; content_read defaults to false.
const OperatorRoleInput = Schema.Struct({
  application_id: AdminApplicationId,
  role: Schema.Literals(OPERATOR_ROLES),
  content_read: Schema.optionalKey(Schema.Boolean),
});

// The whole set of an Operator's roles: one per Application.
const OperatorRolesInput = Schema.Array(OperatorRoleInput).check(
  Schema.isMaxLength(OPERATOR_ROLES_MAX),
  Schema.makeFilter(
    (roles: ReadonlyArray<{ readonly application_id: string }>) =>
      new Set(roles.map((role) => role.application_id)).size === roles.length ||
      "must name each application at most once",
  ),
);

const OperatorEmail = Schema.String.check(
  Schema.isMaxLength(OPERATOR_EMAIL_MAX),
  Schema.isPattern(OPERATOR_EMAIL),
);

// The signed-in Operator (GET /admin/v1/me).
export const MeBody = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
  is_owner: Schema.Boolean,
  roles: Schema.Array(OperatorRoleBody),
});

// An Operator as the Deployment owner manages it. Never a password or token.
export const OperatorBody = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
  is_owner: Schema.Boolean,
  disabled_at: Schema.NullOr(Schema.Date),
  created_at: Schema.Date,
  roles: Schema.Array(OperatorRoleBody),
});

// A single-use link to the Console's set-password page, valid 24 hours.
const SetPasswordLink = Schema.Struct({ set_password_url: Schema.String });

export const ApplicationSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  session_ttl_seconds: Schema.Int,
  session_max_ttl_seconds: Schema.Int,
  created_at: Schema.Date,
  updated_at: Schema.Date,
});

const base = "/admin/v1";
const errors = [BadRequest, Unauthorized, Forbidden];
const operatorParams = { operatorId: Uuid };

// The deployment: the signed-in Operator, the Applications it may
// see, and the Deployment owner's Operator management. Console sessions only.
export class AdminDeploymentApi extends HttpApiGroup.make("deployment")
  .add(
    HttpApiEndpoint.get("me", `${base}/me`, {
      query: NO_QUERY,
      success: MeBody,
      error: errors,
    }),
    // Those the Operator holds a role on; every one for the owner.
    HttpApiEndpoint.get("listApplications", `${base}/applications`, {
      query: AdminPageQuery,
      success: adminPage(ApplicationSummary),
      error: errors,
    }),
    // The Deployment owner's: a new Application with the default policy and
    // session lifetimes.
    HttpApiEndpoint.post("createApplication", `${base}/applications`, {
      query: NO_QUERY,
      payload: Schema.Struct({ id: AdminApplicationId, name: ApplicationName }),
      success: ApplicationSummary.pipe(HttpApiSchema.status(201)),
      error: [...errors, Conflict],
    }),
    HttpApiEndpoint.get("listOperators", `${base}/operators`, {
      query: AdminPageQuery,
      success: adminPage(OperatorBody),
      error: errors,
    }),
    HttpApiEndpoint.post("createOperator", `${base}/operators`, {
      query: NO_QUERY,
      payload: Schema.Struct({
        email: OperatorEmail,
        name: text(OPERATOR_NAME_MAX),
        roles: OperatorRolesInput,
      }),
      success: Schema.Struct({
        operator: OperatorBody,
        set_password_url: Schema.String,
      }).pipe(HttpApiSchema.status(201)),
      error: [...errors, Conflict],
    }),
    // `roles` replaces every role; `disabled` also ends Console sessions.
    HttpApiEndpoint.patch("updateOperator", `${base}/operators/:operatorId`, {
      params: operatorParams,
      query: NO_QUERY,
      payload: Schema.Struct({
        roles: Schema.optionalKey(OperatorRolesInput),
        disabled: Schema.optionalKey(Schema.Boolean),
      }).check(Schema.isMinProperties(1)),
      success: OperatorBody,
      error: [...errors, NotFound],
    }),
    HttpApiEndpoint.post(
      "resetLink",
      `${base}/operators/:operatorId/reset-link`,
      {
        params: operatorParams,
        query: NO_QUERY,
        success: SetPasswordLink,
        error: [...errors, NotFound],
      },
    ),
    // The Deployment owner's: the audit rows of no Application (Operator and
    // Application management, refusals of Operators without a role there),
    // newest first.
    HttpApiEndpoint.get("listAuditEvents", `${base}/audit-events`, {
      query: AuditEventsQuery,
      success: adminPage(AuditEventRow),
      error: errors,
    }),
  )
  .middleware(DeploymentAuthorization) {}
