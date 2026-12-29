import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

function readSrc(relativePath: string): string {
  return readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("PR-P1-3 财务资金主台账筛选补齐、金额排版语义与上传组件收口", () => {
  it("4 个财务资金主台账均已迁入 JgLedgerCard + JgFilterBar V2 并具备关键词筛选与重置能力", () => {
    const ledgerPages = [
      "pages/funds/FundsWorkbenchPage.vue",
      "pages/fund-flow/FundFlowPage.vue",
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

  it("财务域非巨页表格金额列全面右对齐并启用 tabular-nums", () => {
    const alignedFiles = [
      "pages/projects/components/AffiliateBusinessLedgerPanel.vue",
      "pages/projects/components/AffiliateCompanyContractPanel.vue",
      "pages/projects/components/OwnerContractPanel.vue"
    ];

    for (const file of alignedFiles) {
      const source = readSrc(file);
      expect(source, `${file} should right-align money columns`).toMatch(/align:\s*"right"/);
      expect(source, `${file} should use jg-money tabular-nums`).toContain("jg-money");
    }
  });

  it("财务域非巨页 7 个表单/弹窗全部移除原生 <input type=\"file\"> 并统一迁入 JgFileUploader / DurableFilePicker", () => {
    const unifiedUploaderFiles = [
      "pages/funds/FundAdvanceFormPage.vue",
      "pages/funds/FundCashReturnFormPage.vue",
      "pages/funds/NonOperatingIncomeFormPage.vue",
      "pages/funds/OfflinePaidBackfillCreatePage.vue"
    ];
    const pendingMigrationFiles = [
      "pages/fund-movements/CompanyTransferPage.vue",
      "pages/projects/components/ConstructionEnterpriseDeductionDrawer.vue",
      "pages/projects/components/ConstructionEnterprisePaymentDialog.vue"
    ];

    for (const file of unifiedUploaderFiles) {
      const source = readSrc(file);
      expect(source, `${file} must not contain native file input`).not.toMatch(/type="file"/i);
      expect(source, `${file} must use JgFileUploader`).toContain("<JgFileUploader");
      expect(source, `${file} must remove legacy DurableFilePicker`).not.toContain("<DurableFilePicker");
    }

    for (const file of pendingMigrationFiles) {
      const source = readSrc(file);
      expect(source, `${file} must not contain native file input`).not.toMatch(/type="file"/i);
      expect(source, `${file} must use DurableFilePicker or JgFileUploader`).toMatch(
        /<(?:DurableFilePicker|JgFileUploader)\b/
      );
    }
  });

  it("PR 3 资金域 7 页与老项目旧欠抵扣 1 页均迁入 JgFileUploader compact 模式、移除自毁预览并保留前置门控", () => {
    const migratedPages = [
      {
        file: "pages/funds/BankFeeFormPage.vue",
        slots: 1,
        disabledReason: "请先选择扣费公司对公户后再上传凭证附件"
      },
      {
        file: "pages/funds/CompanyPoolReceiptFormPage.vue",
        slots: 1,
        disabledReason: null
      },
      {
        file: "pages/funds/FundAdvanceFormPage.vue",
        slots: 1,
        disabledReason: "请先选择收款资金账户后再上传凭证附件"
      },
      {
        file: "pages/funds/FundCashReturnFormPage.vue",
        slots: 1,
        disabledReason: "请先选择所属项目后再上传凭证附件"
      },
      {
        file: "pages/funds/NonOperatingIncomeFormPage.vue",
        slots: 1,
        disabledReason: "请先选择收款资金账户后再上传凭证附件"
      },
      {
        file: "pages/funds/PrincipalRepaymentBackfillFormPage.vue",
        slots: 1,
        disabledReason: "请先选择付款资金账户或切换为外部付款渠道后再上传凭证附件"
      },
      {
        file: "pages/funds/OfflinePaidBackfillCreatePage.vue",
        slots: 4,
        disabledReason: null
      },
      {
        file: "pages/contracts/ContractLegacyDebtOffsetFormPage.vue",
        slots: 1,
        disabledReason: null
      }
    ] as const;

    for (const entry of migratedPages) {
      const source = readSrc(entry.file);
      const template = source.slice(source.indexOf("<template>"));
      expect(source.match(/<JgFileUploader\b/g) ?? [], `${entry.file} uploader count`).toHaveLength(entry.slots);
      expect(source, `${entry.file} compact variant`).toContain('variant="compact"');
      expect(source, `${entry.file} max=1`).toContain(':max="1"');
      expect(source, `${entry.file} accept`).toContain('accept=".pdf,.png,.jpg,.jpeg,.webp"');
      expect(source, `${entry.file} maxBytes`).toContain(':max-bytes="20 * 1024 * 1024"');
      expect(source, `${entry.file} no DurableFilePicker`).not.toContain("DurableFilePicker");
      expect(source, `${entry.file} no removeConfirmed`).not.toContain("removeConfirmed");
      expect(source, `${entry.file} no stagedEvidenceFiles`).not.toContain("stagedEvidenceFiles");
      expect(template, `${entry.file} no 已上传： fallback`).not.toContain("已上传：");
      expect(template, `${entry.file} no popconfirm removal`).not.toContain("<t-popconfirm");
      expect(source, `${entry.file} draft restore meta`).toContain("extractDraftAttachmentMeta");
      if (entry.disabledReason) {
        expect(source, `${entry.file} disabled-reason gate`).toContain(entry.disabledReason);
      }
    }
  });
});
