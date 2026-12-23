import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { OPERATOR_ROLES, type OperatorRole } from "@/api/types";
import {
  ADMIN_ACTIONS,
  type AdminAction,
  allowedActions,
  holdsAll,
  roleActions,
} from "@/permissions";

// The spec's "Operator roles" table, written out row by row: V viewer,
// Mo moderator, Ma manager, C content_read.
const TABLE: Record<
  AdminAction,
  {
    viewer: boolean;
    moderator: boolean;
    manager: boolean;
    contentRead: boolean;
  }
> = {
  "application.read": {
    viewer: true,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "application.write": {
    viewer: false,
    moderator: false,
    manager: true,
    contentRead: false,
  },
  "policy.write": {
    viewer: false,
    moderator: false,
    manager: true,
    contentRead: false,
  },
  "api_keys.manage": {
    viewer: false,
    moderator: false,
    manager: true,
    contentRead: false,
  },
  "webhooks.manage": {
    viewer: false,
    moderator: false,
    manager: true,
    contentRead: false,
  },
  "push.manage": {
    viewer: false,
    moderator: false,
    manager: true,
    contentRead: false,
  },
  "users.read": {
    viewer: true,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "users.write": {
    viewer: false,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "users.rate_limits": {
    viewer: false,
    moderator: false,
    manager: true,
    contentRead: false,
  },
  "sessions.issue": {
    viewer: false,
    moderator: false,
    manager: false,
    contentRead: false,
  },
  "sessions.revoke": {
    viewer: false,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "channels.read": {
    viewer: true,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "channels.write": {
    viewer: false,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "members.write": {
    viewer: false,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "admins.assign": {
    viewer: false,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "messages.read": {
    viewer: false,
    moderator: false,
    manager: false,
    contentRead: true,
  },
  "messages.delete": {
    viewer: false,
    moderator: true,
    manager: true,
    contentRead: false,
  },
  "audit.read": {
    viewer: false,
    moderator: false,
    manager: true,
    contentRead: false,
  },
};

const expected = (
  role: OperatorRole,
  contentRead: boolean,
  action: AdminAction,
) => TABLE[action][role] || (contentRead && TABLE[action].contentRead);

const appId = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,20}$/);
const role = fc.constantFrom(...OPERATOR_ROLES);

describe("Operator permissions", () => {
  it("grant exactly the spec's role table, for every role, content_read and action", () => {
    for (const r of OPERATOR_ROLES)
      for (const contentRead of [false, true])
        for (const action of ADMIN_ACTIONS)
          expect({
            r,
            contentRead,
            action,
            allowed: roleActions(r, contentRead).has(action),
          }).toEqual({
            r,
            contentRead,
            action,
            allowed: expected(r, contentRead, action),
          });
  });

  it("apply an Operator's role only to the Application it was granted on", () => {
    fc.assert(
      fc.property(
        appId,
        appId,
        role,
        fc.boolean(),
        (granted, other, r, contentRead) => {
          fc.pre(granted !== other);
          const me = {
            is_owner: false,
            roles: [
              { application_id: granted, role: r, content_read: contentRead },
            ],
          };
          expect([...allowedActions(me, granted)].sort()).toEqual(
            [...roleActions(r, contentRead)].sort(),
          );
          expect(allowedActions(me, other).size).toBe(0);
        },
      ),
    );
  });

  it("give the Deployment owner every catalog action on every Application, sessions.issue included, without a role row", () => {
    fc.assert(
      fc.property(appId, (app) => {
        const actions = allowedActions({ is_owner: true, roles: [] }, app);
        expect([...actions].sort()).toEqual([...ADMIN_ACTIONS].sort());
        expect(actions.has("sessions.issue")).toBe(true);
      }),
    );
  });

  it("never grant sessions.issue through a role", () => {
    fc.assert(
      fc.property(appId, role, fc.boolean(), (app, r, contentRead) => {
        const me = {
          is_owner: false,
          roles: [{ application_id: app, role: r, content_read: contentRead }],
        };
        expect(allowedActions(me, app).has("sessions.issue")).toBe(false);
      }),
    );
  });

  it("hold a set of grants only when every grant is held", () => {
    const held = roleActions("manager", false);
    expect(holdsAll(held, ["users.read", "api_keys.manage"])).toBe(true);
    expect(holdsAll(held, ["users.read", "messages.read"])).toBe(false);
    expect(holdsAll(held, ["sessions.issue"])).toBe(false);
    expect(holdsAll(held, [])).toBe(true);
  });

  it("only add to what a role allows as the role rises", () => {
    for (const contentRead of [false, true]) {
      const [viewer, moderator, manager] = OPERATOR_ROLES.map((r) =>
        roleActions(r, contentRead),
      );
      for (const action of viewer ?? [])
        expect(moderator?.has(action)).toBe(true);
      for (const action of moderator ?? [])
        expect(manager?.has(action)).toBe(true);
    }
  });
});
