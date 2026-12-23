import { fuzzParameters } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type AdminActor,
  adminDecision,
  type OperatorRoleGrant,
} from "../src/auth/admin-access";
import {
  ADMIN_ACTIONS,
  KEY_GRANTABLE_ACTIONS,
  OPERATOR_ROLES,
  OWNER_ONLY_ACTIONS,
  operatorActions,
  ROLE_ACTIONS,
  ungrantableActions,
} from "../src/auth/admin-actions";

const APPS = ["alpha", "beta", "gamma"] as const;
const app = fc.constantFrom(...APPS);
const action = fc.constantFrom(...ADMIN_ACTIONS);

const keyActor: fc.Arbitrary<AdminActor> = fc.record({
  _tag: fc.constant("ApiKey" as const),
  keyId: fc.uuid(),
  applicationId: app,
  grants: fc.subarray([...KEY_GRANTABLE_ACTIONS]),
});

const roleGrant: fc.Arbitrary<OperatorRoleGrant> = fc.record({
  role: fc.constantFrom(...OPERATOR_ROLES),
  contentRead: fc.boolean(),
});

const operatorActor: fc.Arbitrary<AdminActor> = fc.record({
  _tag: fc.constant("Operator" as const),
  operatorId: fc.uuid(),
  isOwner: fc.boolean(),
  roles: fc
    .dictionary(app, roleGrant, { maxKeys: APPS.length })
    .map((roles) => new Map(Object.entries(roles))),
});

describe("Operator roles", () => {
  it("are the spec's table: each role extends the one below it", () => {
    expect(ROLE_ACTIONS.viewer).toEqual([
      "application.read",
      "users.read",
      "channels.read",
    ]);
    expect(ROLE_ACTIONS.moderator).toEqual([
      ...ROLE_ACTIONS.viewer,
      "users.write",
      "sessions.revoke",
      "channels.write",
      "members.write",
      "admins.assign",
      "messages.delete",
    ]);
    expect(ROLE_ACTIONS.manager).toEqual([
      ...ROLE_ACTIONS.moderator,
      "application.write",
      "policy.write",
      "api_keys.manage",
      "webhooks.manage",
      "push.manage",
      "audit.read",
      "users.rate_limits",
    ]);
  });

  it("let only a manager, or the Deployment owner, change a User's rate limits", () => {
    fc.assert(
      fc.property(operatorActor, app, (actor, target) => {
        if (actor._tag !== "Operator") throw new Error("expected an Operator");
        expect(adminDecision(actor, "users.rate_limits", target).allowed).toBe(
          actor.isOwner || actor.roles.get(target)?.role === "manager",
        );
      }),
      fuzzParameters(300),
    );
  });

  it("never grant impersonation or owner-only actions, and Content reads only with content_read", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...OPERATOR_ROLES),
        fc.boolean(),
        (role, contentRead) => {
          const actions = operatorActions(role, contentRead);
          expect(actions).not.toContain("sessions.issue");
          for (const ownerOnly of OWNER_ONLY_ACTIONS)
            expect(actions).not.toContain(ownerOnly);
          expect(actions.includes("messages.read")).toBe(contentRead);
          expect(
            actions.filter((granted) => granted !== "messages.read"),
          ).toEqual(ROLE_ACTIONS[role]);
        },
      ),
      fuzzParameters(50),
    );
  });
});

describe("API key grants", () => {
  it("are refused exactly when they leave the key-grantable catalog", () => {
    const requested = fc.array(
      fc.oneof(fc.constantFrom(...ADMIN_ACTIONS), fc.string({ maxLength: 20 })),
      { maxLength: 20 },
    );
    fc.assert(
      fc.property(requested, (grants) => {
        const refused = ungrantableActions(grants);
        expect(refused).toEqual(
          grants.filter(
            (grant) =>
              !(KEY_GRANTABLE_ACTIONS as readonly string[]).includes(grant),
          ),
        );
        expect(refused.length === 0).toBe(
          grants.every((grant) =>
            (KEY_GRANTABLE_ACTIONS as readonly string[]).includes(grant),
          ),
        );
        for (const ownerOnly of OWNER_ONLY_ACTIONS)
          if (grants.includes(ownerOnly)) expect(refused).toContain(ownerOnly);
      }),
      fuzzParameters(300),
    );
  });
});

describe("the Admin API decision", () => {
  it("gives a key a User's rate limits only by its own grant, never with users.write", () => {
    fc.assert(
      fc.property(keyActor, (actor) => {
        if (actor._tag !== "ApiKey") throw new Error("expected a key");
        expect(
          adminDecision(actor, "users.rate_limits", actor.applicationId)
            .allowed,
        ).toBe(actor.grants.includes("users.rate_limits"));
      }),
      fuzzParameters(300),
    );
  });

  it("allows a key exactly its grants on its own application, never the deployment", () => {
    fc.assert(
      fc.property(
        keyActor,
        action,
        fc.option(app, { nil: undefined }),
        (actor, wanted, target) => {
          if (actor._tag !== "ApiKey") throw new Error("expected a key");
          const decision = adminDecision(actor, wanted, target);
          expect(decision.allowed).toBe(
            target === actor.applicationId &&
              (actor.grants as readonly string[]).includes(wanted),
          );
          if (!decision.allowed)
            expect(decision.reason).toBe(
              target !== undefined && target !== actor.applicationId
                ? "wrong_application"
                : "not_granted",
            );
        },
      ),
      fuzzParameters(500),
    );
  });

  it("allows an Operator its role's actions per application, and the owner everything", () => {
    fc.assert(
      fc.property(
        operatorActor,
        action,
        fc.option(app, { nil: undefined }),
        (actor, wanted, target) => {
          if (actor._tag !== "Operator")
            throw new Error("expected an Operator");
          const grant =
            target === undefined ? undefined : actor.roles.get(target);
          const expected =
            actor.isOwner ||
            (grant !== undefined &&
              (
                operatorActions(
                  grant.role,
                  grant.contentRead,
                ) as readonly string[]
              ).includes(wanted));
          expect(adminDecision(actor, wanted, target).allowed).toBe(expected);
        },
      ),
      fuzzParameters(500),
    );
  });
});
