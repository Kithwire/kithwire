import { Effect, Layer, Option } from "effect";
import { type AdminActor, adminDecision } from "../../auth/admin-access";
import type { KeyGrantableAction } from "../../auth/admin-actions";
import { ApiKeyUsage } from "../../auth/api-key-usage";
import { IdentityRepository } from "../../db/identities";
import {
  AdminAuthorization,
  CurrentAdmin,
  CurrentOperator,
  DeploymentAuthorization,
} from "../api/admin-authorization";
import { BadRequest, Forbidden, NotFound } from "../api/rest-errors";
import { AdminActorResolver } from "./admin-actor";
import {
  type AdminAudit,
  type AuditDetails,
  auditOutcome,
  logRejected,
  makeAudit,
  recordAudit,
} from "./admin-audit";
import { ANY_OPERATOR, type AdminCall, readAdminCall } from "./admin-request";

const refuseWith =
  (audit: AdminAudit) =>
  <E>(call: AdminCall, actor: AdminActor, error: E, details?: AuditDetails) =>
    Effect.andThen(audit(call, actor, "deny", details), Effect.fail(error));

const notGrantedAction = (action: string) =>
  new Forbidden({ error: `Action ${action} is not granted` });
const notGranted = (call: AdminCall) => notGrantedAction(call.action);

// A request that does more than its endpoint's action covers needs that
// action too (`users.rate_limits` to set a multiplier through upsertUser),
// decided by adminDecision on the request's Application. The request's audit
// row records that action, allowed or refused.
export const requireAlso = Effect.fn("AdminAuthorization.requireAlso")(
  function* (action: KeyGrantableAction) {
    const { actor, application } = yield* CurrentAdmin;
    yield* recordAudit({ action });
    if (!adminDecision(actor, action, application.id).allowed)
      return yield* notGrantedAction(action);
  },
);

// Why the actor may not take the call's action on `app`, or undefined, and
// where the refusal is filed. A deployment-level action never applies to an
// Application. An actor with no standing on `app` is refused in its own log
// (its key's Application, or the deployment's for an Operator), never in the
// log of the Application it probed.
const refusalOn = (call: AdminCall, app: string, actor: AdminActor) => {
  if (call.action === ANY_OPERATOR) return { error: notGranted(call) };
  const decision = adminDecision(actor, call.action, app);
  if (decision.allowed) return undefined;
  if (decision.reason === "not_granted") return { error: notGranted(call) };
  return {
    error: new Forbidden({
      error:
        actor._tag === "ApiKey"
          ? "API key does not belong to this application"
          : "No role on this application",
    }),
    details: {
      applicationId: actor._tag === "ApiKey" ? actor.applicationId : null,
    },
  };
};

// What an authenticated actor must also have on an Application-level path:
// the action on the path's Application, the Application itself, and any
// legacy user the path names. Each refusal is audited.
const makeAdmit = Effect.gen(function* () {
  const identities = yield* IdentityRepository;
  const refuse = refuseWith(yield* makeAudit);

  return Effect.fn("AdminAuthorization.admit")(function* (
    call: AdminCall,
    app: string,
    actor: AdminActor,
  ) {
    const refusal = refusalOn(call, app, actor);
    if (refusal !== undefined)
      return yield* refuse(call, actor, refusal.error, refusal.details);
    const application = yield* identities.application(app);
    if (Option.isNone(application))
      return yield* refuse(
        call,
        actor,
        new NotFound({ error: "Application not found" }),
      );
    if (
      call.legacyUser !== undefined &&
      Option.isNone(yield* identities.user(app, call.legacyUser))
    )
      return yield* refuse(
        call,
        actor,
        new BadRequest({
          error:
            "Legacy user identifiers must reference an existing application user",
        }),
      );
    return application.value;
  });
});

// Reads the call, refusing a path whose identifiers break their contract
// before any credential is read.
const readValidCall = Effect.fn("AdminAuthorization.readValidCall")(function* (
  ...args: Parameters<typeof readAdminCall>
) {
  const call = yield* readAdminCall(...args);
  if (!call.validPath) {
    yield* logRejected(call, "invalid_path");
    return yield* new BadRequest({ error: "Invalid admin path identifiers" });
  }
  return call;
});

export const AdminAuthorizationLayer = Layer.effect(
  AdminAuthorization,
  Effect.gen(function* () {
    const { resolve: resolveActor } = yield* AdminActorResolver;
    const admit = yield* makeAdmit;
    const audit = yield* makeAudit;
    const usage = yield* ApiKeyUsage;

    return AdminAuthorization.of({
      bearer: Effect.fn("AdminAuthorization.bearer")(function* (
        httpEffect,
        { credential, endpoint, group },
      ) {
        const call = yield* readValidCall(group.identifier, endpoint);
        const actor = yield* resolveActor(call, credential);
        const application = yield* admit(call, call.app ?? "", actor);
        if (actor._tag === "ApiKey") yield* usage.record(actor.keyId);
        return yield* auditOutcome(
          audit,
          call,
          actor,
          Effect.provideService(httpEffect, CurrentAdmin, {
            actor,
            application,
          }),
        );
      }),
    });
  }),
);

// Deployment-level endpoints: Operators only. Any Operator may read itself
// and its Applications; the rest needs an owner-only action.
export const DeploymentAuthorizationLayer = Layer.effect(
  DeploymentAuthorization,
  Effect.gen(function* () {
    const { resolve: resolveActor } = yield* AdminActorResolver;
    const audit = yield* makeAudit;
    const refuse = refuseWith(audit);

    return DeploymentAuthorization.of({
      bearer: Effect.fn("DeploymentAuthorization.bearer")(function* (
        httpEffect,
        { credential, endpoint, group },
      ) {
        const call = yield* readValidCall(group.identifier, endpoint);
        const actor = yield* resolveActor(call, credential);
        if (actor._tag === "ApiKey")
          return yield* refuse(
            call,
            actor,
            new Forbidden({
              error: "API keys cannot use deployment endpoints",
            }),
          );
        if (
          call.action !== ANY_OPERATOR &&
          !adminDecision(actor, call.action, undefined).allowed
        )
          return yield* refuse(call, actor, notGranted(call));
        return yield* auditOutcome(
          audit,
          call,
          actor,
          Effect.provideService(httpEffect, CurrentOperator, { actor }),
        );
      }),
    });
  }),
);
