import { describe, expect, it } from "vitest";
import {
  canAccessJxcIntegration,
  JXC_INTEGRATION_ALLOWED_ROLE_KEYS,
  ROLE_KEYS,
  type RoleKey
} from "./index";

const EXPECTED_ALLOWED_ROLES: readonly RoleKey[] = [
  "super_admin",
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "material_director",
  "material_staff"
];

describe("JXC integration access matrix", () => {
  it("pins the exact allowed role list for 建材进销存 integration", () => {
    expect(JXC_INTEGRATION_ALLOWED_ROLE_KEYS).toEqual(EXPECTED_ALLOWED_ROLES);
    expect(ROLE_KEYS).toHaveLength(22);
  });

  it("evaluates every single one of the 22 ROLE_KEYS accurately", () => {
    const allowedSet = new Set<RoleKey>(EXPECTED_ALLOWED_ROLES);
    const allowedResults: RoleKey[] = [];
    const deniedResults: RoleKey[] = [];

    for (const role of ROLE_KEYS) {
      const actual = canAccessJxcIntegration([role]);
      expect(actual, `role=${role}`).toBe(allowedSet.has(role));
      if (actual) {
        allowedResults.push(role);
      } else {
        deniedResults.push(role);
      }
    }

    expect(allowedResults).toHaveLength(9);
    expect(deniedResults).toHaveLength(13);
    expect(new Set(allowedResults)).toEqual(allowedSet);
  });

  it("returns false for empty, undefined, or null role arrays", () => {
    expect(canAccessJxcIntegration([])).toBe(false);
    expect(canAccessJxcIntegration(undefined)).toBe(false);
    expect(canAccessJxcIntegration(null)).toBe(false);
  });

  it("grants access when an authorized role is combined with unauthorized roles", () => {
    expect(canAccessJxcIntegration(["employee", "material_staff"])).toBe(true);
    expect(canAccessJxcIntegration(["contract_staff", "deputy_general_manager"])).toBe(true);
    expect(canAccessJxcIntegration(["contract_staff", "project_manager", "employee"])).toBe(false);
  });
});
