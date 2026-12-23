import type { Me, OperatorRole } from "./api/types";

// The Admin API's action catalog (spec "Action catalog"; the gateway's
// auth/admin-actions.ts). Operator roles and API key grants draw from it.
export const ADMIN_ACTIONS = [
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
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

// `applications.create` and `operators.manage` belong to the Deployment owner
// alone (`Me.is_owner`) and are never grantable to an API key. The owner also
// holds every action above on every Application, `sessions.issue` included.

const VIEWER: readonly AdminAction[] = [
  "application.read",
  "users.read",
  "channels.read",
];
const MODERATOR: readonly AdminAction[] = [
  ...VIEWER,
  "users.write",
  "sessions.revoke",
  "channels.write",
  "members.write",
  "admins.assign",
  "messages.delete",
];
const MANAGER: readonly AdminAction[] = [
  ...MODERATOR,
  "application.write",
  "policy.write",
  "api_keys.manage",
  "webhooks.manage",
  "push.manage",
  "audit.read",
  "users.rate_limits",
];

/** What each Operator role allows. No role grants `sessions.issue`; only the owner holds it. */
export const ROLE_ACTIONS: Readonly<
  Record<OperatorRole, readonly AdminAction[]>
> = {
  viewer: VIEWER,
  moderator: MODERATOR,
  manager: MANAGER,
};

/** The actions a role row allows: its role's, plus `messages.read` with `content_read`. */
export function roleActions(
  role: OperatorRole,
  contentRead: boolean,
): ReadonlySet<AdminAction> {
  return new Set<AdminAction>([
    ...ROLE_ACTIONS[role],
    ...(contentRead ? (["messages.read"] as const) : []),
  ]);
}

const NOTHING: ReadonlySet<AdminAction> = new Set();
const EVERYTHING: ReadonlySet<AdminAction> = new Set(ADMIN_ACTIONS);

/**
 * What the Operator may do on one Application. The Deployment owner holds
 * every catalog action on every Application (`sessions.issue` included);
 * anyone else holds what their role row there allows, or nothing without one.
 * The server still decides; this only hides controls.
 */
export function allowedActions(
  me: Pick<Me, "is_owner" | "roles">,
  applicationId: string,
): ReadonlySet<AdminAction> {
  if (me.is_owner) return EVERYTHING;
  const row = me.roles.find((grant) => grant.application_id === applicationId);
  return row ? roleActions(row.role, row.content_read) : NOTHING;
}

/** Whether every one of `grants` is among `held`: an actor gives or takes over only what it holds. */
export function holdsAll(
  held: ReadonlySet<AdminAction>,
  grants: readonly string[],
): boolean {
  return grants.every((grant) => held.has(grant as AdminAction));
}
