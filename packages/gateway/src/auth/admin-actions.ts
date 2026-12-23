// One catalog for Operator roles and API key grants.

// What an API key may be granted, and what Operator roles are made of.
export const KEY_GRANTABLE_ACTIONS = [
  "application.read",
  "application.write",
  "policy.write",
  "api_keys.manage",
  "webhooks.manage",
  "push.manage",
  "users.read",
  "users.write",
  "users.rate_limits",
  "sessions.issue",
  "sessions.revoke",
  "channels.read",
  "channels.write",
  "members.write",
  "admins.assign",
  "messages.read",
  "messages.delete",
  "audit.read",
] as const;
export type KeyGrantableAction = (typeof KEY_GRANTABLE_ACTIONS)[number];

// Deployment-level actions of the Deployment owner, never grantable to a key.
export const OWNER_ONLY_ACTIONS = [
  "applications.create",
  "operators.manage",
] as const;
export type OwnerOnlyAction = (typeof OWNER_ONLY_ACTIONS)[number];

export const ADMIN_ACTIONS = [
  ...KEY_GRANTABLE_ACTIONS,
  ...OWNER_ONLY_ACTIONS,
] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

const GRANTABLE: ReadonlySet<string> = new Set(KEY_GRANTABLE_ACTIONS);

export const isKeyGrantableAction = (
  action: string,
): action is KeyGrantableAction => GRANTABLE.has(action);

// The requested grants that an API key may not hold: unknown actions and
// owner-only ones. Empty when every grant is grantable.
export const ungrantableActions = (
  grants: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  grants.filter((grant) => !isKeyGrantableAction(grant));

export const OPERATOR_ROLES = ["viewer", "moderator", "manager"] as const;
export type OperatorRole = (typeof OPERATOR_ROLES)[number];

const VIEWER = [
  "application.read",
  "users.read",
  "channels.read",
] as const satisfies ReadonlyArray<KeyGrantableAction>;
const MODERATOR = [
  ...VIEWER,
  "users.write",
  "sessions.revoke",
  "channels.write",
  "members.write",
  "admins.assign",
  "messages.delete",
] as const satisfies ReadonlyArray<KeyGrantableAction>;
const MANAGER = [
  ...MODERATOR,
  "application.write",
  "policy.write",
  "api_keys.manage",
  "webhooks.manage",
  "push.manage",
  "audit.read",
  // A User's rate limit multiplier: a quota, not a profile.
  "users.rate_limits",
] as const satisfies ReadonlyArray<KeyGrantableAction>;

// Each role includes the one below it. No role grants `sessions.issue`
// (impersonation is for backends: only keys granted it and the Deployment
// owner, who holds every action, may issue Sessions) or `messages.read`,
// which only `content_read` adds. `webhooks.manage` chooses where an
// Application's events are sent, so it is a manager's, and so is `push.manage`,
// which holds its Firebase credentials; sending Message content through either
// takes `messages.read` too.
export const ROLE_ACTIONS: Readonly<
  Record<OperatorRole, ReadonlyArray<KeyGrantableAction>>
> = { viewer: VIEWER, moderator: MODERATOR, manager: MANAGER };

// What an Operator's role on one Application allows.
export const operatorActions = (
  role: OperatorRole,
  contentRead: boolean,
): ReadonlyArray<KeyGrantableAction> =>
  contentRead ? [...ROLE_ACTIONS[role], "messages.read"] : ROLE_ACTIONS[role];
