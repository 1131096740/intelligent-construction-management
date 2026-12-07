import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BUSINESS_ACTIONS,
  canPerform,
  resolveEffectiveRoleKeys,
  type BusinessAction
} from "./permissions";
import { GLOBAL_BUSINESS_ROLE_KEYS, ROLE_KEYS, type RoleKey } from "./roles";
import {
  CONTRACT_VERSION_STATUSES,
  SETTLEMENT_STATUSES,
  canCreatePaymentFromSettlementStatus,
  canCreateSettlementFromContractStatus
} from "./statuses";

const SEED = 20261208;
const NUM_RUNS = 150;

const BUSINESS_APPROVAL_ACTIONS: readonly BusinessAction[] = BUSINESS_ACTIONS.filter((action) =>
  action.endsWith(".approve")
);

const roleSubsetArb = fc.subarray([...ROLE_KEYS], { minLength: 0, maxLength: 6 });

describe("F9 PBT: RBAC permission redlines & status gate invariants", () => {
  it("super_admin alone is never authorized for any business approval action", () => {
    for (const action of BUSINESS_APPROVAL_ACTIONS) {
      expect(canPerform(action, ["super_admin"])).toBe(false);
    }
  });

  it("chairman and general_manager alone cannot approve settlements", () => {
    fc.assert(
      fc.property(
        fc.subarray<RoleKey>(["chairman", "general_manager", "super_admin", "employee"], {
          minLength: 0,
          maxLength: 4
        }),
        (roles) => {
          expect(canPerform("settlement.approve", roles)).toBe(false);
        }
      ),
      { seed: SEED, numRuns: 50 }
    );
  });

  it("resolveEffectiveRoleKeys strips non-global roles and super_admin from globalRoleKeys", () => {
    const globalAllowedSet = new Set<RoleKey>(GLOBAL_BUSINESS_ROLE_KEYS);

    fc.assert(
      fc.property(roleSubsetArb, (globalAssigned) => {
        const effective = resolveEffectiveRoleKeys(globalAssigned, []);
        for (const role of effective) {
          expect(globalAllowedSet.has(role)).toBe(true);
        }
        expect(effective).not.toContain("super_admin");
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("canPerform is monotonic with respect to adding roles", () => {
    const actionArb = fc.constantFrom<BusinessAction>(...BUSINESS_ACTIONS);
    fc.assert(
      fc.property(actionArb, roleSubsetArb, roleSubsetArb, (action, base, extra) => {
        if (canPerform(action, base)) {
          expect(canPerform(action, [...base, ...extra])).toBe(true);
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("contract -> settlement and settlement -> payment status gates are fail-closed", () => {
    for (const status of CONTRACT_VERSION_STATUSES) {
      expect(canCreateSettlementFromContractStatus(status)).toBe(status === "effective");
    }
    for (const status of SETTLEMENT_STATUSES) {
      const expected = status === "effective" || status === "partially_paid";
      expect(canCreatePaymentFromSettlementStatus(status)).toBe(expected);
    }
  });
});
