import { CLIENT_ACTIONS, type ClientAction } from "@kithwire/chat-core";
import type { Policy, PolicyPreset } from "@/api/types";

// The policy action catalog is the client action list in @kithwire/chat-core,
// the same list the gateway's auth/policy.ts validates against.
export const POLICY_ACTIONS: readonly ClientAction[] = CLIENT_ACTIONS;

export type ListKey = "allow" | "deny";
export type RoleKey = "member" | "admin";

export const POLICY_COLUMNS: ReadonlyArray<{ list: ListKey; role: RoleKey }> = [
  { list: "allow", role: "member" },
  { list: "allow", role: "admin" },
  { list: "deny", role: "member" },
  { list: "deny", role: "admin" },
];

export interface PolicyDraft {
  preset: PolicyPreset;
  lists: Record<`${ListKey}.${RoleKey}`, ReadonlySet<ClientAction>>;
}

export function draftFromPolicy(policy: Policy): PolicyDraft {
  return {
    preset: policy.preset,
    lists: {
      "allow.member": new Set(policy.allow?.member ?? []),
      "allow.admin": new Set(policy.allow?.admin ?? []),
      "deny.member": new Set(policy.deny?.member ?? []),
      "deny.admin": new Set(policy.deny?.admin ?? []),
    },
  };
}

/** The draft with one action toggled in one list. */
export function toggle(
  draft: PolicyDraft,
  list: ListKey,
  role: RoleKey,
  action: ClientAction,
): PolicyDraft {
  const key = `${list}.${role}` as const;
  const next = new Set(draft.lists[key]);
  if (next.has(action)) next.delete(action);
  else next.add(action);
  return { ...draft, lists: { ...draft.lists, [key]: next } };
}

const ordered = (actions: ReadonlySet<ClientAction>) =>
  POLICY_ACTIONS.filter((action) => actions.has(action));

/** The policy the gateway stores, lists in catalog order. */
export function policyFromDraft(draft: PolicyDraft): Policy {
  return {
    preset: draft.preset,
    allow: {
      member: ordered(draft.lists["allow.member"]),
      admin: ordered(draft.lists["allow.admin"]),
    },
    deny: {
      member: ordered(draft.lists["deny.member"]),
      admin: ordered(draft.lists["deny.admin"]),
    },
  };
}
