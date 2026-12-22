import {
  type AdminAction,
  KEY_GRANTABLE_ACTIONS,
  type KeyGrantableAction,
  type OperatorRole,
  operatorActions,
} from "./admin-actions";

// Who calls the Admin API. The authentication middleware resolves
// exactly one actor per request; adminDecision decides what it may do.

// A backend's API key: one Application, its grants only.
export interface ApiKeyActor {
  readonly _tag: "ApiKey";
  readonly keyId: string;
  readonly applicationId: string;
  readonly grants: ReadonlyArray<KeyGrantableAction>;
}

export interface OperatorRoleGrant {
  readonly role: OperatorRole;
  readonly contentRead: boolean;
}

// A person signed in to the Console, resolved from a Console session.
export interface OperatorActor {
  readonly _tag: "Operator";
  readonly operatorId: string;
  readonly isOwner: boolean;
  // Application id → the Operator's role on it.
  readonly roles: ReadonlyMap<string, OperatorRoleGrant>;
}

export type AdminActor = ApiKeyActor | OperatorActor;

export type AdminRefusal =
  // The actor has no standing on the Application at all.
  | "wrong_application"
  // The actor's grants or role do not include the action.
  | "not_granted";

export type AdminDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: AdminRefusal };

const ALLOW: AdminDecision = { allowed: true };
const refuse = (reason: AdminRefusal): AdminDecision => ({
  allowed: false,
  reason,
});

// The one decision for every Admin API request: may `actor` do `action` on
// `applicationId` (undefined for deployment-level actions)? The Deployment
// owner holds every catalog action on every Application, `sessions.issue`
// included, plus the owner-only deployment actions; a key never acts outside
// its Application or on the deployment.
export const adminDecision = (
  actor: AdminActor,
  action: AdminAction,
  applicationId: string | undefined,
): AdminDecision => {
  if (actor._tag === "Operator" && actor.isOwner) return ALLOW;
  if (applicationId === undefined) return refuse("not_granted");
  const allowed: ReadonlyArray<AdminAction> | undefined = heldActions(
    actor,
    applicationId,
  );
  if (allowed === undefined) return refuse("wrong_application");
  return allowed.includes(action) ? ALLOW : refuse("not_granted");
};

// The grantable actions `actor` holds on `applicationId`, which bound the API
// keys it may create or manage there: a key's grants, an Operator's role, every
// one for the Deployment owner. Undefined without standing on the Application.
export const heldActions = (
  actor: AdminActor,
  applicationId: string,
): ReadonlyArray<KeyGrantableAction> | undefined => {
  if (actor._tag === "ApiKey")
    return actor.applicationId === applicationId ? actor.grants : undefined;
  if (actor.isOwner) return KEY_GRANTABLE_ACTIONS;
  const grant = actor.roles.get(applicationId);
  return grant && operatorActions(grant.role, grant.contentRead);
};

// What an audit row records of the actor. Never a secret.
export const auditActor = (
  actor: AdminActor,
): { readonly type: "api_key" | "operator"; readonly id: string } =>
  actor._tag === "ApiKey"
    ? { type: "api_key", id: actor.keyId }
    : { type: "operator", id: actor.operatorId };

// The actor as one string, `operator:<id>` or `api_key:<id>`: who issued a
// Session or created an API key.
export const actorLabel = (actor: AdminActor): string => {
  const { type, id } = auditActor(actor);
  return `${type}:${id}`;
};
