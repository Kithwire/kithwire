import { CLIENT_ACTIONS, type ClientAction } from "@kithwire/chat-core";
import { Schema } from "effect";

export const ChannelStatus = Schema.Literals(["active", "ended", "archived"]);
export type ChannelStatus = typeof ChannelStatus.Type;

const Grants = Schema.Struct({
  member: Schema.optional(Schema.Array(Schema.Literals(CLIENT_ACTIONS))),
  admin: Schema.optional(Schema.Array(Schema.Literals(CLIENT_ACTIONS))),
});
// An application's policy: a preset, then overrides per role.
export const Policy = Schema.Struct({
  preset: Schema.Literals(["server_managed", "collaborative"]),
  allow: Schema.optional(Grants),
  deny: Schema.optional(Grants),
});
export type Policy = typeof Policy.Type;

export interface SessionPrincipal {
  applicationId: string;
  userId: string;
  sessionId: string;
  expiresAt: number;
}
export interface PolicyResource {
  applicationId: string;
  policy: Policy;
  activeSession: boolean;
  exists: boolean;
  isMember: boolean;
  isAdmin: boolean;
  ownerId?: string;
  // Undefined for an application-wide action such as channel.create.
  status?: ChannelStatus;
}
export type Decision =
  | { allowed: true }
  | { allowed: false; status: 401 | 403 | 404; reason: string };
const MEMBER_ACTIONS: ClientAction[] = [
  "channel.read",
  "channel.list",
  "message.send",
  "message.update_own",
  "message.delete_own",
];
// Application-scoped actions that do not target a single channel.
const APPLICATION_ACTIONS: ReadonlySet<ClientAction> = new Set([
  "channel.create",
  "channel.list",
]);
const ADMIN_ACTIONS: ClientAction[] = ["message.delete_any"];
const COLLABORATIVE_ADMIN: ClientAction[] = [
  "channel.update",
  "member.add",
  "member.remove",
];
// Actions on a message that only its sender may take.
const OWN_MESSAGE_ACTIONS: ReadonlySet<ClientAction> = new Set([
  "message.update_own",
  "message.delete_own",
]);
// What an action on someone else's message needs instead.
const ON_ANOTHER_USERS_MESSAGE: Partial<Record<ClientAction, ClientAction>> = {
  "message.delete_own": "message.delete_any",
};

// A channel that is not active can still be read, and nothing else.
// `channel.list` is an application-scoped policy action and is never emitted
// in per-channel capabilities (so existing 0.2.0 clients keep working).
const permittedIn = (action: ClientAction, status?: ChannelStatus) =>
  status === undefined
    ? true
    : action === "channel.list"
      ? false
      : status === "active" || action === "channel.read";

// The action a request for `action` on a message sent by `ownerId` amounts to.
export const actionOnMessage = (
  action: ClientAction,
  ownerId: string,
  userId: string,
): ClientAction =>
  ownerId === userId ? action : (ON_ANOTHER_USERS_MESSAGE[action] ?? action);

// What the preset grants, before the policy's own allows and denies.
const presetGrants = (policy: Policy, isAdmin: boolean): ClientAction[] => {
  const collaborative = policy.preset === "collaborative";
  return [
    ...MEMBER_ACTIONS,
    ...(isAdmin ? ADMIN_ACTIONS : []),
    ...(collaborative ? (["channel.create", "member.leave"] as const) : []),
    ...(collaborative && isAdmin ? COLLABORATIVE_ADMIN : []),
  ];
};

export function capabilities(
  policy: Policy,
  isAdmin: boolean,
  status?: ChannelStatus,
): ClientAction[] {
  const allowed = new Set<ClientAction>([
    ...presetGrants(policy, isAdmin),
    // An admin may do what a member may (only an admin deny takes it away).
    ...(policy.allow?.member ?? []),
    ...(isAdmin ? (policy.allow?.admin ?? []) : []),
  ]);
  for (const action of policy.deny?.[isAdmin ? "admin" : "member"] ?? [])
    allowed.delete(action);
  return CLIENT_ACTIONS.filter(
    (action) => allowed.has(action) && permittedIn(action, status),
  );
}

// What a plain member and an admin may do in a channel.
export const capabilitiesByRole = (policy: Policy, status: ChannelStatus) => ({
  member: capabilities(policy, false, status),
  admin: capabilities(policy, true, status),
});

export function authorize(
  principal: SessionPrincipal,
  action: ClientAction,
  resource: PolicyResource,
): Decision {
  const deny = (status: 401 | 403 | 404, reason: string): Decision => ({
    allowed: false,
    status,
    reason,
  });
  if (principal.applicationId !== resource.applicationId)
    return deny(404, "Resource not found");
  if (!resource.activeSession) return deny(401, "Inactive session");
  if (!resource.exists) return deny(404, "Resource not found");
  if (!APPLICATION_ACTIONS.has(action) && !resource.isMember)
    return deny(403, "Not a participant");
  if (!capabilities(resource.policy, resource.isAdmin).includes(action))
    return deny(403, "Action denied by policy");
  if (OWN_MESSAGE_ACTIONS.has(action) && resource.ownerId !== principal.userId)
    return deny(403, "Message belongs to another user");
  if (!permittedIn(action, resource.status))
    return deny(403, "Channel is not active");
  return { allowed: true };
}

export const identityKey = (applicationId: string, userId: string) =>
  JSON.stringify([applicationId, userId]);
