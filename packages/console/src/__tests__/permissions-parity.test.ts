import { describe, expect, it } from "vitest";
import {
  KEY_GRANTABLE_ACTIONS,
  OPERATOR_ROLES as GATEWAY_OPERATOR_ROLES,
  ROLE_ACTIONS as GATEWAY_ROLE_ACTIONS,
  operatorActions,
} from "../../../gateway/src/auth/admin-actions";
import { OPERATOR_ROLES } from "@/api/types";
import { ADMIN_ACTIONS, ROLE_ACTIONS, roleActions } from "@/permissions";

describe("permissions gateway parity", () => {
  it("matches KEY_GRANTABLE_ACTIONS in exact order", () => {
    expect([...ADMIN_ACTIONS]).toEqual([...KEY_GRANTABLE_ACTIONS]);
  });

  it("matches OPERATOR_ROLES in exact order", () => {
    expect([...OPERATOR_ROLES]).toEqual([...GATEWAY_OPERATOR_ROLES]);
  });

  it("matches ROLE_ACTIONS and content_read expansion for every Operator role", () => {
    for (const role of GATEWAY_OPERATOR_ROLES) {
      expect([...ROLE_ACTIONS[role]]).toEqual([...GATEWAY_ROLE_ACTIONS[role]]);
      for (const contentRead of [false, true]) {
        expect([...roleActions(role, contentRead)].sort()).toEqual(
          [...operatorActions(role, contentRead)].sort(),
        );
      }
    }
  });
});
