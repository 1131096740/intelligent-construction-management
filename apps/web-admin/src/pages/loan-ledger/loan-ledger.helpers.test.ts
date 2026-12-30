import { describe, expect, it } from "vitest";
import {
  borrowerKindLabel,
  buildBilateralOffsetCreateRoute,
  buildLoanLedgerTabs,
  buildRepaymentCreateRoute,
  formatLoanLedgerYuan,
  isPositiveYuan,
  normalizeLoanLedgerTab,
  outboundStatusTagTheme,
  resolveCompanyTransferDetailRoute,
  resolveLoanLedgerActionPermissions,
  subtractNonNegativeLoanLedgerYuan,
  sumLoanLedgerYuan
} from "./loan-ledger.helpers";

describe("loan-ledger.helpers", () => {
  it("严格按 D11 精确控制各角色写按钮显隐，会计与高管全量只读", () => {
    for (const readonlyRole of [
      "finance_accountant",
      "chairman",
      "general_manager",
      "deputy_general_manager"
    ] as const) {
      const perms = resolveLoanLedgerActionPermissions([readonlyRole]);
      expect(perms.isReadOnly, `${readonlyRole} 必须全量只读`).toBe(true);
      expect(perms.canCreateApprovalLoan).toBe(false);
      expect(perms.canCreateBackfillLoan).toBe(false);
      expect(perms.canCreateRepayment).toBe(false);
      expect(perms.canCreateBilateralOffset).toBe(false);
      expect(perms.canCreateInboundAdvance).toBe(false);
      expect(perms.canCreatePrincipalBackfill).toBe(false);
    }

    expect(resolveLoanLedgerActionPermissions(["finance_accountant"]).canOpenFundAccounts).toBe(true);
    expect(resolveLoanLedgerActionPermissions(["chairman"]).canOpenFundAccounts).toBe(true);
    expect(resolveLoanLedgerActionPermissions(["general_manager"]).canOpenFundAccounts).toBe(true);
    expect(resolveLoanLedgerActionPermissions(["deputy_general_manager"]).canOpenFundAccounts).toBe(true);

    const comprehensive = resolveLoanLedgerActionPermissions(["comprehensive_director"]);
    expect(comprehensive.isReadOnly).toBe(false);
    expect(comprehensive.canCreateApprovalLoan).toBe(true);
    expect(comprehensive.canCreateBackfillLoan).toBe(true);
    expect(comprehensive.canCreateRepayment).toBe(true);
    expect(comprehensive.canCreateBilateralOffset).toBe(false);
    expect(comprehensive.canCreateInboundAdvance).toBe(true);
    expect(comprehensive.canCreatePrincipalBackfill).toBe(true);

    for (const financeRole of ["finance_director", "finance_staff"] as const) {
      const perms = resolveLoanLedgerActionPermissions([financeRole]);
      expect(perms.isReadOnly).toBe(false);
      expect(perms.canCreateApprovalLoan).toBe(true);
      expect(perms.canCreateBackfillLoan).toBe(true);
      expect(perms.canCreateRepayment).toBe(true);
      expect(perms.canCreateBilateralOffset).toBe(true);
      expect(perms.canCreateInboundAdvance).toBe(true);
      expect(perms.canCreatePrincipalBackfill).toBe(true);
      expect(perms.canOpenFundAccounts).toBe(true);
    }
  });

  it("使用 BigInt 精确格式化金额并判断正值，避免浮点误差", () => {
    expect(formatLoanLedgerYuan("123456.7800")).toBe("¥123,456.78");
    expect(formatLoanLedgerYuan("12.3456")).toBe("¥12.3456");
    expect(formatLoanLedgerYuan("-880.5000")).toBe("-¥880.50");
    expect(formatLoanLedgerYuan("500.0000", { signed: true })).toBe("+¥500.00");
    expect(formatLoanLedgerYuan(null)).toBe("—");
    expect(formatLoanLedgerYuan(undefined)).toBe("—");
    expect(formatLoanLedgerYuan(null, { fallback: "¥0.00" })).toBe("¥0.00");
    expect(subtractNonNegativeLoanLedgerYuan("15000.0000", "5000.0000")).toBe("10000.0000");
    expect(subtractNonNegativeLoanLedgerYuan("5000.0000", "8000.0000")).toBe("0.0000");
    expect(isPositiveYuan("0.0001")).toBe(true);
    expect(isPositiveYuan("0.0000")).toBe(false);
    expect(isPositiveYuan("-1.0000")).toBe(false);
    expect(sumLoanLedgerYuan(["50000.0000", "15000.2500"])).toBe("65000.2500");
    expect(sumLoanLedgerYuan(["50000.0000", undefined, null])).toBe("50000.0000");
  });

  it("规范化 Tab 参数、构建跳转深链与状态配色", () => {
    expect(normalizeLoanLedgerTab("employee")).toBe("employee");
    expect(normalizeLoanLedgerTab("inbound")).toBe("inbound");
    expect(normalizeLoanLedgerTab("company_transfers")).toBe("company_transfers");
    expect(normalizeLoanLedgerTab("invalid")).toBe("outbound");
    expect(normalizeLoanLedgerTab(undefined)).toBe("outbound");

    expect(buildBilateralOffsetCreateRoute()).toBe("/借款总台账/双向互抵/新建");
    expect(buildBilateralOffsetCreateRoute("person:张三")).toBe(
      "/借款总台账/双向互抵/新建?counterpartyKey=person%3A%E5%BC%A0%E4%B8%89"
    );
    expect(buildRepaymentCreateRoute("person:张三")).toBe(
      "/借款总台账/收回本金/新建?counterpartyKey=person%3A%E5%BC%A0%E4%B8%89"
    );
    expect(resolveCompanyTransferDetailRoute({ id: "ct-1", detailRoute: "" })).toBe(
      "/公司互转台账?recordId=ct-1"
    );
    expect(
      resolveCompanyTransferDetailRoute({ id: "ct-1", detailRoute: "/公司互转台账?recordId=ct-1" })
    ).toBe("/公司互转台账?recordId=ct-1");

    expect(borrowerKindLabel("construction_enterprise")).toBe("施工企业");
    expect(outboundStatusTagTheme("confirmed")).toBe("success");
    expect(outboundStatusTagTheme("approval_pending")).toBe("warning");
    expect(outboundStatusTagTheme("reversed")).toBe("danger");

    const tabs = buildLoanLedgerTabs(null);
    expect(tabs.map((tab) => tab.value)).toEqual([
      "outbound",
      "employee",
      "inbound",
      "company_transfers"
    ]);
  });
});
