import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { isApplicationId, isUuid } from "../../auth/identifiers";
import {
  generateSetPasswordToken,
  setPasswordOrigin,
  setPasswordUrl,
} from "../../auth/operators/set-password-token";
import { GatewayConfig } from "../../config";
import { ApplicationRepository } from "../../db/applications";
import {
  type OperatorRoleGrant,
  type OperatorRow,
  OperatorRepository,
} from "../../db/operators";
import { RestApi } from "../api/api";
import type { AdminDeploymentApi } from "../api/admin-deployment-api";
import { CurrentOperator } from "../api/admin-authorization";
import { ADMIN_PAGE_DEFAULT } from "../api/admin-pages";
import type { RequestOf } from "../api/request-of";
import { BadRequest, Conflict, NotFound } from "../api/rest-errors";
import { recordAudit } from "./admin-audit";
import { makeListAuditEvents } from "./admin-audit-events";
import { nextTimeCursor, readTimeCursor } from "./admin-cursors";

type Request<Name extends keyof (typeof AdminDeploymentApi)["endpoints"]> =
  RequestOf<typeof AdminDeploymentApi, Name>;

const operatorNotFound = () => new NotFound({ error: "Operator not found" });
const unknownApplication = () =>
  new BadRequest({ error: "A role names an application that does not exist" });

const operatorBody = (operator: OperatorRow) => ({
  id: operator.id,
  email: operator.email,
  name: operator.name,
  is_owner: operator.is_owner,
  disabled_at: operator.disabled_at,
  created_at: operator.created_at,
  roles: operator.roles,
});

const roleGrants = (
  roles: ReadonlyArray<{
    readonly application_id: string;
    readonly role: OperatorRoleGrant["role"];
    readonly content_read?: boolean;
  }>,
): ReadonlyArray<OperatorRoleGrant> =>
  roles.map(({ application_id, role, content_read }) => ({
    application_id,
    role,
    content_read: content_read ?? false,
  }));

const makeMe = Effect.gen(function* () {
  const operators = yield* OperatorRepository;
  return Effect.fn("DeploymentHandlers.me")(function* () {
    const { actor } = yield* CurrentOperator;
    const operator = yield* operators
      .find(actor.operatorId)
      .pipe(Effect.flatMap(Effect.fromOption), Effect.orDie);
    const { id, email, name, is_owner, roles } = operator;
    return { id, email, name, is_owner, roles };
  });
});

const makeListApplications = Effect.gen(function* () {
  const applications = yield* ApplicationRepository;
  return Effect.fn("DeploymentHandlers.listApplications")(function* ({
    query,
  }: Request<"listApplications">) {
    const { actor } = yield* CurrentOperator;
    const after = yield* readTimeCursor(query.cursor, isApplicationId);
    const page = yield* applications.list(
      actor.isOwner ? undefined : actor.operatorId,
      after,
      query.limit ?? ADMIN_PAGE_DEFAULT,
    );
    return { items: page.applications, next_cursor: nextTimeCursor(page.next) };
  });
});

const makeCreateApplication = Effect.gen(function* () {
  const applications = yield* ApplicationRepository;
  return Effect.fn("DeploymentHandlers.createApplication")(function* ({
    payload,
  }: Request<"createApplication">) {
    const application = yield* applications
      .create(payload.id, payload.name)
      .pipe(
        Effect.catchTag("ApplicationIdTaken", () =>
          Effect.fail(
            new Conflict({
              error: "An Application with this id already exists",
            }),
          ),
        ),
      );
    // Filed under the new Application, whose log then begins with it.
    yield* recordAudit({
      created: { application_id: application.id },
      applicationId: application.id,
    });
    return application;
  });
});

const makeListOperators = Effect.gen(function* () {
  const operators = yield* OperatorRepository;
  return Effect.fn("DeploymentHandlers.listOperators")(function* ({
    query,
  }: Request<"listOperators">) {
    const after = yield* readTimeCursor(query.cursor, isUuid);
    const page = yield* operators.list(
      after,
      query.limit ?? ADMIN_PAGE_DEFAULT,
    );
    return {
      items: page.operators.map(operatorBody),
      next_cursor: nextTimeCursor(page.next),
    };
  });
});

// Set-password links point at the Console of this deployment.
const makeLink = Effect.map(GatewayConfig, (config) => {
  const origin = setPasswordOrigin(
    config.console.enabled ? config.console.publicUrl : undefined,
    config.port,
  );
  return (token: string) => setPasswordUrl(origin, token);
});

const makeCreateOperator = Effect.gen(function* () {
  const operators = yield* OperatorRepository;
  const link = yield* makeLink;
  return Effect.fn("DeploymentHandlers.createOperator")(function* ({
    payload,
  }: Request<"createOperator">) {
    const token = generateSetPasswordToken();
    const operator = yield* operators
      .create(
        {
          email: payload.email.toLowerCase(),
          name: payload.name,
          roles: roleGrants(payload.roles),
        },
        token,
      )
      .pipe(
        Effect.catchTags({
          OperatorEmailTaken: () =>
            Effect.fail(
              new Conflict({
                error: "An Operator with this email already exists",
              }),
            ),
          UnknownApplication: () => Effect.fail(unknownApplication()),
        }),
      );
    yield* recordAudit({ created: { operator_id: operator.id } });
    return {
      operator: operatorBody(operator),
      set_password_url: link(token.token),
    };
  });
});

const makeUpdateOperator = Effect.gen(function* () {
  const operators = yield* OperatorRepository;
  return Effect.fn("DeploymentHandlers.updateOperator")(function* ({
    params,
    payload,
  }: Request<"updateOperator">) {
    const updated = yield* operators
      .update(params.operatorId, {
        roles:
          payload.roles === undefined ? undefined : roleGrants(payload.roles),
        disabled: payload.disabled,
      })
      .pipe(
        Effect.catchTags({
          UnknownApplication: () => Effect.fail(unknownApplication()),
          LastActiveOwner: () =>
            Effect.fail(
              new BadRequest({
                error: "The last active owner cannot be disabled",
              }),
            ),
        }),
      );
    if (Option.isNone(updated)) return yield* operatorNotFound();
    return operatorBody(updated.value);
  });
});

const makeResetLink = Effect.gen(function* () {
  const operators = yield* OperatorRepository;
  const link = yield* makeLink;
  return Effect.fn("DeploymentHandlers.resetLink")(function* ({
    params,
  }: Request<"resetLink">) {
    const token = generateSetPasswordToken();
    if (!(yield* operators.issueToken(params.operatorId, token)))
      return yield* operatorNotFound();
    return { set_password_url: link(token.token) };
  });
});

const makeDeploymentAuditEvents = Effect.gen(function* () {
  const list = yield* makeListAuditEvents;
  return ({ query }: Request<"listAuditEvents">) => list(null, query);
});

export const DeploymentHandlers = HttpApiBuilder.group(
  RestApi,
  "deployment",
  (handlers) =>
    Effect.map(
      Effect.all({
        me: makeMe,
        listApplications: makeListApplications,
        createApplication: makeCreateApplication,
        listOperators: makeListOperators,
        createOperator: makeCreateOperator,
        updateOperator: makeUpdateOperator,
        resetLink: makeResetLink,
        listAuditEvents: makeDeploymentAuditEvents,
      }),
      (all) => handlers.handleAll(all),
    ),
);
