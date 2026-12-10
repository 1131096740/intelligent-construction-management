import { describe, expect, it } from "vitest";
import {
  resolveOperationalPaymentOpeningPolicy,
  validateOperationalPaymentOpeningSelection
} from "./operational-payment-opening";

describe("operational-payment-opening three-state policy (#704)", () => {
  it("auto-locks included_in_opening and disables balance deduction when paidAt < asOfDate", () => {
    const policy = resolveOperationalPaymentOpeningPolicy({
      asOfDate: "2026-12-07",
      balanceYuan: "5000.0000",
      paidAt: "2026-11-03",
      hasEligibleSources: true,
      actionLabel: "付款"
    });
    expect(policy.dateZone).toBe("before");
    expect(policy.forcedTreatment).toBe("included_in_opening");
    expect(policy.includedInOpeningDisabled).toBe(false);
    expect(policy.notIncludedDisabled).toBe(true);
    expect(policy.notIncludedDisabledReason).toContain("早于该账户核对日");
    expect(validateOperationalPaymentOpeningSelection(policy, "not_included", "")).toContain("早于");
    expect(validateOperationalPaymentOpeningSelection(policy, "included_in_opening", "   ")).toContain("核对说明");
    expect(validateOperationalPaymentOpeningSelection(policy, "included_in_opening", "12月7日前已付")).toBeNull();
  });

  it("allows two-way choice on paidAt === asOfDate when balance is known and sources exist", () => {
    const policy = resolveOperationalPaymentOpeningPolicy({
      asOfDate: "2026-12-07",
      balanceYuan: "5000.0000",
      paidAt: "2026-12-07",
      hasEligibleSources: true,
      actionLabel: "放款"
    });
    expect(policy.dateZone).toBe("same_day");
    expect(policy.forcedTreatment).toBeNull();
    expect(policy.includedInOpeningDisabled).toBe(false);
    expect(policy.notIncludedDisabled).toBe(false);
    expect(policy.sameDayReminder).toContain("2026-12-07");
    expect(validateOperationalPaymentOpeningSelection(policy, "not_included", "")).toBeNull();
    expect(validateOperationalPaymentOpeningSelection(policy, "included_in_opening", "盘点前已放款")).toBeNull();
  });

  it("auto-locks not_included and disables included_in_opening when paidAt > asOfDate", () => {
    const policy = resolveOperationalPaymentOpeningPolicy({
      asOfDate: "2026-12-07",
      balanceYuan: "5000.0000",
      paidAt: "2026-12-08",
      hasEligibleSources: true,
      actionLabel: "付款"
    });
    expect(policy.dateZone).toBe("after");
    expect(policy.forcedTreatment).toBe("not_included");
    expect(policy.includedInOpeningDisabled).toBe(true);
    expect(policy.notIncludedDisabled).toBe(false);
    expect(validateOperationalPaymentOpeningSelection(policy, "included_in_opening", "说明")).toContain("晚于");
    expect(validateOperationalPaymentOpeningSelection(policy, "not_included", "")).toBeNull();
  });

  it("disables balance deduction when balanceYuan is null (unknown) while allowing included_in_opening on or before asOfDate", () => {
    const sameDayUnknown = resolveOperationalPaymentOpeningPolicy({
      asOfDate: "2026-12-07",
      balanceYuan: null,
      paidAt: "2026-12-07",
      hasEligibleSources: false,
      actionLabel: "付款"
    });
    expect(sameDayUnknown.currentBalanceKnown).toBe(false);
    expect(sameDayUnknown.notIncludedDisabled).toBe(true);
    expect(sameDayUnknown.includedInOpeningDisabled).toBe(false);
    expect(sameDayUnknown.forcedTreatment).toBe("included_in_opening");
    expect(validateOperationalPaymentOpeningSelection(sameDayUnknown, "included_in_opening", "未知余额核对前已付")).toBeNull();

    const afterUnknown = resolveOperationalPaymentOpeningPolicy({
      asOfDate: "2026-12-07",
      balanceYuan: null,
      paidAt: "2026-12-09",
      hasEligibleSources: false,
      actionLabel: "付款"
    });
    expect(afterUnknown.includedInOpeningDisabled).toBe(true);
    expect(afterUnknown.notIncludedDisabled).toBe(true);
    expect(validateOperationalPaymentOpeningSelection(afterUnknown, "not_included", "")).toContain("余额待核对");
  });
});
