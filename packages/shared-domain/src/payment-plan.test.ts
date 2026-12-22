import { describe, expect, it } from "vitest";
import {
  isAllowedPaymentPlanSourceType,
  isPaymentPlanEditableStatus,
  PAYMENT_PLAN_AFFILIATE_ONLY_BALANCE_ROLE_KEYS,
  PAYMENT_PLAN_AFFILIATE_SOURCE_TYPES,
  PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
  PAYMENT_PLAN_APPROVAL_FLOW_TYPE,
  PAYMENT_PLAN_BALANCE_VISIBILITIES,
  PAYMENT_PLAN_EDITABLE_STATUSES,
  PAYMENT_PLAN_FINAL_OR_APPROVAL_ROLES,
  PAYMENT_PLAN_FIXED_SINGLE_APPROVAL_ROLES,
  PAYMENT_PLAN_FULL_BALANCE_ROLE_KEYS,
  PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
  PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
  PAYMENT_PLAN_NUMBER_PREFIX,
  PAYMENT_PLAN_OUR_COMPANY_SOURCE_TYPES,
  PAYMENT_PLAN_PERIOD_TYPES,
  PAYMENT_PLAN_PERIOD_TYPE_LABELS,
  PAYMENT_PLAN_SOURCE_TYPES,
  PAYMENT_PLAN_SOURCE_TYPE_LABELS,
  PAYMENT_PLAN_STATUSES,
  PAYMENT_PLAN_STATUS_LABELS,
  PAYMENT_PLAN_SUBJECT_TYPES,
  PAYMENT_PLAN_SUBJECT_TYPE_LABELS,
  resolvePaymentPlanBalanceVisibility,
  resolvePaymentPlanConditionalApprovalRoles
} from "./payment-plan";
import { ROLE_KEYS, type RoleKey } from "./roles";

describe("payment-plan shared domain contract", () => {
  it("exports stable constants and labels for statuses, periods, subjects, and sources", () => {
    expect(PAYMENT_PLAN_NUMBER_PREFIX).toBe("ZJJH");
    expect(PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE).toBe("project_fund_plan");
    expect(PAYMENT_PLAN_APPROVAL_FLOW_TYPE).toBe("payment_plan.approve");
    expect(PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY).toBe("project_fund_plan.header_v1");
    expect(PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY).toBe("project_fund_plan.line_v1");

    for (const status of PAYMENT_PLAN_STATUSES) {
      expect(PAYMENT_PLAN_STATUS_LABELS[status]).toBeTruthy();
      expect(isPaymentPlanEditableStatus(status)).toBe(
        (PAYMENT_PLAN_EDITABLE_STATUSES as readonly string[]).includes(status)
      );
    }
    for (const periodType of PAYMENT_PLAN_PERIOD_TYPES) {
      expect(PAYMENT_PLAN_PERIOD_TYPE_LABELS[periodType]).toBeTruthy();
    }
    for (const subjectType of PAYMENT_PLAN_SUBJECT_TYPES) {
      expect(PAYMENT_PLAN_SUBJECT_TYPE_LABELS[subjectType]).toBeTruthy();
    }
    for (const sourceType of PAYMENT_PLAN_SOURCE_TYPES) {
      expect(PAYMENT_PLAN_SOURCE_TYPE_LABELS[sourceType]).toBeTruthy();
    }
    expect(PAYMENT_PLAN_BALANCE_VISIBILITIES).toEqual([
      "full",
      "affiliate_only",
      "hidden"
    ]);
  });

  it("enforces section-scoped source types and hard-forbids contract_advance on affiliate section", () => {
    for (const sourceType of PAYMENT_PLAN_OUR_COMPANY_SOURCE_TYPES) {
      expect(isAllowedPaymentPlanSourceType("our_company", sourceType)).toBe(true);
    }
    expect(
      isAllowedPaymentPlanSourceType("our_company", "affiliate_settlement_fact")
    ).toBe(false);
    expect(
      isAllowedPaymentPlanSourceType("our_company", "affiliate_direct_payment")
    ).toBe(false);

    for (const sourceType of PAYMENT_PLAN_AFFILIATE_SOURCE_TYPES) {
      expect(isAllowedPaymentPlanSourceType("affiliate", sourceType)).toBe(true);
    }
    expect(isAllowedPaymentPlanSourceType("affiliate", "contract_advance")).toBe(
      false
    );
    expect(isAllowedPaymentPlanSourceType("affiliate", "contract_due")).toBe(true);
    expect(isAllowedPaymentPlanSourceType("affiliate", "settlement")).toBe(true);
  });

  it("classifies balance visibility strictly into full, affiliate_only, and hidden tiers", () => {
    const fullSet = new Set<RoleKey>(PAYMENT_PLAN_FULL_BALANCE_ROLE_KEYS);
    const affiliateOnlySet = new Set<RoleKey>(
      PAYMENT_PLAN_AFFILIATE_ONLY_BALANCE_ROLE_KEYS
    );

    expect(fullSet).toEqual(
      new Set([
        "finance_director",
        "finance_accountant",
        "finance_staff",
        "comprehensive_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ])
    );
    expect(affiliateOnlySet).toEqual(
      new Set(["project_manager", "contract_director"])
    );

    for (const role of ROLE_KEYS) {
      const expected = fullSet.has(role)
        ? "full"
        : affiliateOnlySet.has(role)
          ? "affiliate_only"
          : "hidden";
      expect(resolvePaymentPlanBalanceVisibility([role])).toBe(expected);
    }

    // Explicitly verify hidden tier for contract_staff, comprehensive_staff, material_director, super_admin
    for (const hiddenRole of [
      "contract_staff",
      "comprehensive_staff",
      "material_director",
      "employee",
      "super_admin"
    ] as const) {
      expect(resolvePaymentPlanBalanceVisibility([hiddenRole])).toBe("hidden");
    }

    // Multi-role union promotes to highest authorized tier
    expect(
      resolvePaymentPlanBalanceVisibility(["contract_staff", "contract_director"])
    ).toBe("affiliate_only");
    expect(
      resolvePaymentPlanBalanceVisibility(["project_manager", "finance_director"])
    ).toBe("full");
    expect(resolvePaymentPlanBalanceVisibility([])).toBe("hidden");
  });

  it("merges conditional approval roles by contract type union without duplicates", () => {
    expect(PAYMENT_PLAN_FIXED_SINGLE_APPROVAL_ROLES).toEqual([
      "project_manager",
      "contract_director",
      "finance_director",
      "deputy_general_manager"
    ]);
    expect(PAYMENT_PLAN_FINAL_OR_APPROVAL_ROLES).toEqual([
      "chairman",
      "general_manager"
    ]);

    expect(resolvePaymentPlanConditionalApprovalRoles([])).toEqual([]);
    expect(
      resolvePaymentPlanConditionalApprovalRoles([
        "material_purchase",
        "equipment_rental"
      ])
    ).toEqual(["material_director"]);
    expect(
      resolvePaymentPlanConditionalApprovalRoles([
        "labor_subcontract",
        "professional_subcontract",
        "other",
        "general_direct_payment"
      ])
    ).toEqual(["comprehensive_director"]);
    expect(
      resolvePaymentPlanConditionalApprovalRoles(["other"])
    ).toEqual(["comprehensive_director"]);
    expect(
      resolvePaymentPlanConditionalApprovalRoles(["general_direct_payment"])
    ).toEqual(["comprehensive_director"]);
    expect(PAYMENT_PLAN_SOURCE_TYPE_LABELS.affiliate_direct_payment).toBe("施工企业直接付款");
    expect(
      resolvePaymentPlanConditionalApprovalRoles([
        "material_purchase",
        "labor_subcontract",
        "equipment_rental",
        "other"
      ])
    ).toEqual(["material_director", "comprehensive_director"]);
  });
});
