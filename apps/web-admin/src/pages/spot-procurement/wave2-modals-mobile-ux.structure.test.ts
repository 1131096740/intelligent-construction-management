import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function readPage(relativeToPagesDir: string): string {
  return readFileSync(new URL(`../${relativeToPagesDir}`, import.meta.url), "utf8");
}

describe("Wave 2 modals Esc/danger semantics, procurement mobile cards, and detail mobile hierarchy", () => {
  it("removes bare close-on-esc-keydown=false across all 6 business domains and enforces danger vs warning semantics", () => {
    const modalFiles = [
      "loan-ledger/OutboundLoanBackfillDetailPage.vue",
      "loan-ledger/OutboundLoanRepaymentDetailPage.vue",
      "loan-ledger/LoanBilateralOffsetDetailPage.vue",
      "loan-ledger/OutboundLoanDetailPage.vue",
      "loan-ledger/components/OutboundLoanApprovalPanel.vue",
      "loan-ledger/components/OutboundLoanWriteOffModal.vue",
      "general-procurement/GeneralProcurementDetailPage.vue",
      "general-procurement/components/GeneralProcurementPaymentDialog.vue",
      "general-procurement/components/ProcurementDraftDrawer.vue",
      "spot-procurement/SpotProcurementWorkbenchPage.vue",
      "spot-procurement/SpotProcurementDetailPage.vue",
      "spot-procurement/SpotProcurementPaymentDetailPage.vue",
      "spot-procurement/components/DirectSpotPaymentDialog.vue",
      "clearing/ClearingWorkbenchPage.vue",
      "project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue",
      "necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue"
    ];

    for (const file of modalFiles) {
      const source = readPage(file);
      expect(source, `${file} should not hard-disable Escape close`).not.toContain(
        ':close-on-esc-keydown="false"'
      );
    }

    const approvalPanel = readPage("loan-ledger/components/OutboundLoanApprovalPanel.vue");
    expect(approvalPanel).toContain("{ content: '确认驳回', theme: 'danger', loading: busy }");
    expect(approvalPanel).toContain("{ content: '确认撤回', theme: 'warning', loading: busy }");

    const gpDetail = readPage("general-procurement/GeneralProcurementDetailPage.vue");
    expect(gpDetail).toContain("{ content: '确认撤销', theme: 'danger', loading: busy }");
    expect(gpDetail).toContain("{ content: '确认撤回', theme: 'danger', loading: busy }");
    expect(gpDetail).toContain("{ content: '确认放弃', theme: 'danger', loading: busy }");

    const restrictionActions = readPage("necessary-expense-reserves/components/CashRestrictionEntryActions.vue");
    expect(restrictionActions).toContain('theme="warning"');
    expect(restrictionActions).toContain("退回修改");

    const loanLedger = readPage("loan-ledger/LoanLedgerPage.vue");
    expect(loanLedger).toContain('class="loan-ledger__filter-check"');
    expect(loanLedger).toContain("min-height: var(--jg-layout-control-height)");
  });

  it("auto-commits active grid edits on save and upgrades spot procurement create dialog UX", () => {
    const gpDrawer = readPage("general-procurement/components/ProcurementDraftDrawer.vue");
    expect(gpDrawer).toContain("commitActiveEdit");
    expect(gpDrawer).not.toContain(':disabled="loading || editorPending"');

    const spotWorkbench = readPage("spot-procurement/SpotProcurementWorkbenchPage.vue");
    expect(spotWorkbench).toContain("commitActiveEdit");
    expect(spotWorkbench).toContain("cleanDepartmentText");
    expect(spotWorkbench).toContain("create-optional-section");
    expect(spotWorkbench).toContain("hasUnsavedCreate.value\n      ? \"填写已暂存本机，保存草稿后才能在其他设备继续。\"");
    expect(spotWorkbench.indexOf("<ProcurementLineEditor")).toBeLessThan(
      spotWorkbench.indexOf('class="create-optional-section"')
    );
  });

  it("aligns detail header hierarchy, draft risk collapse, version mobile cards, and compact mobile tabs", () => {
    for (const file of [
      "spot-procurement/SpotProcurementDetailPage.vue",
      "general-procurement/GeneralProcurementDetailPage.vue"
    ]) {
      const source = readPage(file);
      expect(source.indexOf("<JgDetailHeader")).toBeLessThan(
        source.indexOf("<JgApprovalRiskSummaryCard")
      );
      expect(source).toContain('class="detail-risk-collapse"');
    }

    const spotDetail = readPage("spot-procurement/SpotProcurementDetailPage.vue");
    expect(spotDetail).toContain('class="version-cards jg-mobile-record-list"');
    expect(spotDetail).toContain("cleanDepartmentDisplay");

    const expenseDetail = readPage("expense-claims/ExpenseClaimDetailPage.vue");
    expect(expenseDetail).toContain("useCompactViewport");
    expect(expenseDetail).toContain('{ value: "business", label: "业务" }');
    expect(expenseDetail).toContain('{ value: "funds", label: "资金" }');
  });
});
