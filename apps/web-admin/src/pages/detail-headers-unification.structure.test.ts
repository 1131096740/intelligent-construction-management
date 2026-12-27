import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readPage = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

const WAVE_5A_DETAIL_PAGES = [
  "./contract-templates/ContractTemplateReadonlyDetailPage.vue",
  "./contracts/ContractLegacyDebtOffsetDetailPage.vue",
  "./contracts/ExternalContractDetailPage.vue",
  "./funds/BankFeeDetailPage.vue",
  "./funds/CompanyPoolReceiptDetailPage.vue",
  "./funds/FundAdvanceDetailPage.vue",
  "./funds/FundCashReturnDetailPage.vue",
  "./funds/FundPrincipalReturnDetailPage.vue",
  "./funds/NonOperatingIncomeDetailPage.vue",
  "./funds/OfflinePaidBackfillDetailPage.vue",
  "./funds/PrincipalRepaymentBackfillDetailPage.vue",
  "./loan-ledger/LoanBilateralOffsetDetailPage.vue",
  "./loan-ledger/OutboundLoanBackfillDetailPage.vue",
  "./loan-ledger/OutboundLoanDetailPage.vue",
  "./loan-ledger/OutboundLoanRepaymentDetailPage.vue",
  "./loan-ledger/OutboundLoanWriteOffDetailPage.vue",
  "./projects/ProjectExpenseApprovalDetailPage.vue",
  "./temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue"
] as const;

describe("Wave 5A: 18 个详情页统一接入 JgDetailHeader 与综合采购清单前置审批守卫", () => {
  it.each(WAVE_5A_DETAIL_PAGES)(
    "%s 已接入 JgDetailHeader、补齐 5 要素摘要并清零裸 t-tag 与警告按钮",
    (relativePath) => {
      const source = readPage(relativePath);
      const templateMatch = source.match(/<template>([\s\S]*)<\/template>/u);
      expect(templateMatch).not.toBeNull();
      const template = templateMatch![1];

      expect(source).toContain('from "../../components/JgDetailHeader.vue"');
      expect(template).toContain("<JgDetailHeader");
      expect(template).toContain("#actions");
      expect(template).toContain(":party-facts=");
      expect(template).toContain(":kpi-items=");
      expect(template).toContain(":business-code=");
      expect(template).toMatch(/:?status-tone=/u);
      expect(template).toMatch(/:?current-node=/u);
      expect(template).toMatch(/:?next-step=/u);
      expect(template).toMatch(/:?subtitle=/u);

      // 零裸 <t-tag> 与零非破坏性 <t-button theme="warning">
      expect(template).not.toMatch(/<t-tag\b/iu);
      expect(template).not.toMatch(/<t-button\b[^>]*\btheme="warning"/iu);
      expect(template).not.toMatch(/<JgActionButton\b[^>]*\btheme="warning"/iu);
    }
  );

  it("ExternalContractDetailPage 与 TemporaryContractAdvanceDetailPage 已补齐 jg-responsive-detail 响应式骨架", () => {
    for (const relativePath of [
      "./contracts/ExternalContractDetailPage.vue",
      "./temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue"
    ]) {
      const source = readPage(relativePath);
      expect(source).toContain("jg-responsive-detail");
    }
  });

  it("GeneralProcurementDetailPage 将「采购需求清单」置于审批操作区（JgInlineApprovalPanel）上方", () => {
    const source = readPage("./general-procurement/GeneralProcurementDetailPage.vue");
    const templateMatch = source.match(/<template>([\s\S]*)<\/template>/u);
    expect(templateMatch).not.toBeNull();
    const template = templateMatch![1];

    const itemsHeadingIndex = template.indexOf("<h2>采购需求清单</h2>");
    const requestGridIndex = template.indexOf("<GeneralProcurementRequestGrid");
    const approvalPanelIndex = template.indexOf("<JgInlineApprovalPanel");
    const approvalProgressIndex = template.indexOf("<ApprovalProgressPanel");

    expect(itemsHeadingIndex).toBeGreaterThan(-1);
    expect(requestGridIndex).toBeGreaterThan(itemsHeadingIndex);
    expect(approvalPanelIndex).toBeGreaterThan(requestGridIndex);
    expect(approvalProgressIndex).toBeGreaterThan(approvalPanelIndex);
    expect(template).not.toMatch(/<t-tag\b/iu);
  });
});
