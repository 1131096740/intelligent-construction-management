import { describe, expect, it } from "vitest";
import {
  DIRECTOR_PROXY_SUBMIT_LABEL,
  DIRECTOR_PROXY_WARNING_MESSAGE,
  canActorExecuteCompanyAccount,
  canActorExecutePublicCashAccount,
  canExecuteFundAccount,
  isFinanceAccountantOnly,
  isFinanceCashier,
  isFinanceDirectorOnly,
  normalizeDirectorProxyReason,
  requiresDirectorProxyReason,
  resolveEffectiveRoleKeys,
  resolvePaymentExecutionMode,
  resolvePaymentSubmitLabel,
  validateDirectorProxyReason
} from "./payment-execution-role";

describe("payment-execution-role", () => {
  it("resolves effective roles prioritizing globalRoleKeys", () => {
    expect(resolveEffectiveRoleKeys({ globalRoleKeys: ["finance_director"], roleKeys: ["employee"] })).toEqual([
      "finance_director"
    ]);
    expect(resolveEffectiveRoleKeys({ globalRoleKeys: [], roleKeys: ["finance_staff"] })).toEqual([
      "finance_staff"
    ]);
    expect(resolveEffectiveRoleKeys(null)).toEqual([]);
  });

  it("enforces strict role gates for company vs public_cash accounts", () => {
    const companyAccount = { kind: "company" as const, companyEntityId: "co-1" };
    const publicCashCustodian = { kind: "public_cash" as const, isPublicCashCustodian: true };
    const publicCashNonCustodian = { kind: "public_cash" as const, isPublicCashCustodian: false };

    // Cashier (finance_staff): company allowed, public_cash forbidden
    expect(canExecuteFundAccount(companyAccount, ["finance_staff"])).toBe(true);
    expect(canExecuteFundAccount(publicCashCustodian, ["finance_staff"])).toBe(false);
    expect(canActorExecutePublicCashAccount(["finance_staff"], true)).toBe(false);
    expect(resolvePaymentExecutionMode("company", ["finance_staff"])).toBe("cashier");
    expect(resolvePaymentExecutionMode("public_cash", ["finance_staff"])).toBe("forbidden");
    expect(requiresDirectorProxyReason("company", ["finance_staff"])).toBe(false);

    // Finance director without cashier: company proxy allowed, public_cash forbidden
    expect(canExecuteFundAccount(companyAccount, ["finance_director"])).toBe(true);
    expect(canExecuteFundAccount(publicCashCustodian, ["finance_director"])).toBe(false);
    expect(resolvePaymentExecutionMode("company", ["finance_director"])).toBe("director_proxy");
    expect(resolvePaymentExecutionMode("public_cash", ["finance_director"])).toBe("forbidden");
    expect(requiresDirectorProxyReason("company", ["finance_director"])).toBe(true);
    expect(requiresDirectorProxyReason("public_cash", ["finance_director"])).toBe(false);

    // Dual finance_director + finance_staff: acts as cashier, no proxy reason required
    expect(isFinanceCashier(["finance_director", "finance_staff"])).toBe(true);
    expect(isFinanceDirectorOnly(["finance_director", "finance_staff"])).toBe(false);
    expect(requiresDirectorProxyReason("company", ["finance_director", "finance_staff"])).toBe(false);

    // Comprehensive director custodian: public_cash allowed, company forbidden
    expect(canExecuteFundAccount(publicCashCustodian, ["comprehensive_director"])).toBe(true);
    expect(canExecuteFundAccount(publicCashNonCustodian, ["comprehensive_director"])).toBe(false);
    expect(canExecuteFundAccount(companyAccount, ["comprehensive_director"])).toBe(false);
    expect(canActorExecuteCompanyAccount(["comprehensive_director"])).toBe(false);
    expect(resolvePaymentExecutionMode("public_cash", ["comprehensive_director"], { isPublicCashCustodian: true })).toBe(
      "public_cash_custodian"
    );
    expect(resolvePaymentExecutionMode("company", ["comprehensive_director"])).toBe("forbidden");

    // Finance accountant: strictly read-only
    expect(isFinanceAccountantOnly(["finance_accountant"])).toBe(true);
    expect(canExecuteFundAccount(companyAccount, ["finance_accountant"])).toBe(false);
    expect(canExecuteFundAccount(publicCashCustodian, ["finance_accountant"])).toBe(false);
    expect(resolvePaymentExecutionMode("company", ["finance_accountant"])).toBe("forbidden");
  });

  it("validates director proxy reason length (2..500 trimmed chars)", () => {
    expect(validateDirectorProxyReason("", false)).toBeNull();
    expect(validateDirectorProxyReason("", true)).toBe(
      "财务主管代出纳办理对公实付必须填写代办原因（2-500字）"
    );
    expect(validateDirectorProxyReason(" 急 ", true)).toBe(
      "财务主管代出纳办理对公实付必须填写代办原因（2-500字）"
    );
    expect(validateDirectorProxyReason("出纳请假，财务主管紧急代办", true)).toBeNull();
    expect(validateDirectorProxyReason("a".repeat(501), true)).toBe(
      "财务主管代出纳办理对公实付必须填写代办原因（2-500字）"
    );
    expect(normalizeDirectorProxyReason("  出纳出差代办  ", true)).toBe("出纳出差代办");
    expect(normalizeDirectorProxyReason("  出纳出差代办  ", false)).toBeUndefined();
  });

  it("resolves submit label and warning text", () => {
    expect(DIRECTOR_PROXY_WARNING_MESSAGE).toContain("财务主管代出纳办理对公实付");
    expect(resolvePaymentSubmitLabel("确认登记实付", false)).toBe("确认登记实付");
    expect(resolvePaymentSubmitLabel("确认登记实付", true)).toBe(DIRECTOR_PROXY_SUBMIT_LABEL);
    expect(resolvePaymentSubmitLabel("登记实际转账", true, "代出纳登记实际转账")).toBe("代出纳登记实际转账");
  });
});
