import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

function readSrc(relativePath: string): string {
  return readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("PR-P1-3 财务资金主台账筛选补齐、金额排版语义与上传组件收口", () => {
  it("7 个财务资金主台账均已迁入 JgLedgerCard + JgFilterBar V2 并具备关键词筛选与重置能力", () => {
    const ledgerPages = [
      "pages/funds/FundsWorkbenchPage.vue",
      "pages/fund-executions/FundExecutionWorkbenchPage.vue",
      "pages/fund-flow/FundFlowPage.vue",
      "pages/clearing/ClearingWorkbenchPage.vue",
      "pages/necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue",
      "pages/project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue",
      "pages/projects/ProjectRosterPage.vue"
    ];

    for (const file of ledgerPages) {
      const source = readSrc(file);
      expect(source, `${file} should use JgLedgerCard`).toContain("<JgLedgerCard");
      expect(source, `${file} should use JgFilterBar`).toContain("<JgFilterBar");
      expect(source, `${file} should declare explicit filter-mode`).toMatch(/filter-mode="(?:server|client-all)"/);
      expect(source, `${file} should bind v-model:keyword`).toContain("v-model:keyword=");
      expect(source, `${file} should wire @reset`).toContain("@reset=");
    }
  });

  it("FundsWorkbenchPage 升级为 7 列零横向滚动双相对方标准台账，保留批量选单、公司互转入口与列设置原子列并移除底部冗余关系台账", () => {
    const source = readSrc("pages/funds/FundsWorkbenchPage.vue");
    expect(source).toContain("<t-pagination");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("<JgPartyPair");
    expect(source).toContain("<JgMobileRecordCard");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain("schemaVersion: 6");
    expect(source).toContain("selectedProjectId");
    expect(source).toContain("公司互转台账");
    expect(source).toContain('{ key: "matterSummary", label: "事项与来源", required: true, defaultWidth: 248, minWidth: 210, cellRole: "full-name" }');
    expect(source).toContain('{ key: "code", label: "业务编号", defaultVisible: false, defaultWidth: 160, cellRole: "code" }');
    expect(source).not.toContain("<BusinessMobileCards");
    expect(source).not.toContain("<t-tag");
    expect(source).not.toContain("ContractRelationshipLedger");
  });

  it("FundExecutionWorkbenchPage 将顶部静态计数升级为可点击状态 Tab，接入 JgLedgerTable 并拆出独立右对齐金额列", () => {
    const source = readSrc("pages/fund-executions/FundExecutionWorkbenchPage.vue");
    expect(source).toContain('v-model:active-tab="activeStatusTab"');
    expect(source).toContain(':tabs="statusTabs"');
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain('{ key: "amountCents", label: "金额（元）", defaultWidth: 150, cellRole: "money", align: "right", sortable: true }');
    expect(source).toContain("jg-money--inflow");
    expect(source).toContain("jg-money--outflow");
    expect(source).not.toContain("ContractRelationshipLedger");
  });

  it("FundFlowPage 修复 scoped CSS 金额色覆写 Bug，接入标准分页与风险负余额红色语义", () => {
    const source = readSrc("pages/fund-flow/FundFlowPage.vue");
    expect(source).toContain("<t-pagination");
    expect(source).not.toContain("previousPage");
    expect(source).not.toContain("nextPage");
    expect(source).toContain("jg-money--inflow");
    expect(source).toContain("jg-money--outflow");
    expect(source).toContain("jg-money--risk");
    expect(source).not.toContain("jg-ledger-summary-bar");
    expect(source).toContain('value: formatSignedAmount(value.inflowCents, "+")');
    expect(source).toContain('value: formatSignedAmount(value.outflowCents, "-")');
    expect(source).not.toMatch(/\.flow-amount--strong\s*\{[^}]*color\s*:/s);
    expect(source).not.toMatch(/\.flow-amount\s*\{[^}]*color\s*:/s);
  });

  it("收尾与质保预留金与争议冻结资金统一业务术语并用 JgBusinessHelp 替代原生 details", () => {
    const reserve = readSrc("pages/necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue");
    const dispute = readSrc("pages/project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue");

    for (const source of [reserve, dispute]) {
      expect(source).toContain("<JgBusinessHelp");
      expect(source).toContain("<JgMoneyInput");
      expect(source).not.toContain("<details");
    }
    expect(reserve).not.toContain("建立必要准备");
    expect(dispute).not.toContain("建立争议资金");
  });

  it("财务域非巨页表格金额列全面右对齐并启用 tabular-nums", () => {
    const alignedFiles = [
      "pages/clearing/ClearingWorkbenchPage.vue",
      "pages/clearing/GlobalInvoiceWorkbenchPage.vue",
      "pages/projects/ProjectOperatingTakeoverPage.vue",
      "pages/projects/components/AffiliateBusinessLedgerPanel.vue",
      "pages/projects/components/AffiliateCompanyContractPanel.vue",
      "pages/projects/components/OwnerContractPanel.vue",
      "pages/projects/components/ProjectCloseProfitPanel.vue",
      "pages/projects/components/ProjectFinancingQuotaPanel.vue"
    ];

    for (const file of alignedFiles) {
      const source = readSrc(file);
      expect(source, `${file} should right-align money columns`).toMatch(/align:\s*"right"/);
      expect(source, `${file} should use jg-money tabular-nums`).toContain("jg-money");
    }
  });

  it("财务域非巨页 7 个表单/弹窗全部移除原生 <input type=\"file\"> 并统一迁入 DurableFilePicker", () => {
    const pickerFiles = [
      "pages/fund-movements/CompanyTransferPage.vue",
      "pages/funds/FundAdvanceFormPage.vue",
      "pages/funds/FundCashReturnFormPage.vue",
      "pages/funds/NonOperatingIncomeFormPage.vue",
      "pages/funds/OfflinePaidBackfillCreatePage.vue",
      "pages/projects/components/ConstructionEnterpriseDeductionDrawer.vue",
      "pages/projects/components/ConstructionEnterprisePaymentDialog.vue"
    ];

    for (const file of pickerFiles) {
      const source = readSrc(file);
      expect(source, `${file} must not contain native file input`).not.toMatch(/type="file"/i);
      expect(source, `${file} must use DurableFilePicker`).toContain("<DurableFilePicker");
    }
  });

  it("GlobalInvoiceWorkbenchPage 映射中文触发原因并使用 JgResultState 消除伪空态加载", () => {
    const source = readSrc("pages/clearing/GlobalInvoiceWorkbenchPage.vue");
    expect(source).toContain("<JgResultState");
    expect(source).not.toContain("<t-empty");
    expect(source).toContain("impactReasonLabel");
    expect(source).toContain("原发票作废");
    expect(source).not.toContain('{ colKey: "reasonCode"');
  });
});
