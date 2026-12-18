import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contractLedgerColumns,
  contractStatusFilterOptions
} from "./contract-list.config";
import {
  defaultPaymentLedgerColumnKeys,
  paymentLedgerColumns
} from "../payments/payment-list.config";
import { HOME_WORK_ITEM_COLUMNS } from "../home/home.config";

function readPage(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

describe("PR-P1-1 core flow ledgers (JgLedgerCard + JgFilterBar V2)", () => {
  it("migrates ContractListPage to JgLedgerCard + JgFilterBar V2 + JgLedgerTable with enum status select, reset, and 4-view server filters", () => {
    const source = readPage("./ContractListPage.vue");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain('filter-mode="server"');
    expect(source).toContain(":show-search-button=\"true\"");
    expect(source).toContain(":show-reset=\"true\"");
    expect(source).toContain("@reset=\"resetContractFilters\"");
    expect(source).toContain("statusSelectOptions");
    expect(source).not.toContain('placeholder="输入合同状态"');
    expect(source).not.toContain("导出可见台账");
    expect(source).toContain("导出当前筛选");
    expect(source).toContain("列设置");
    expect(source).not.toContain("filterContractLedgerRows(");
    expect(source).toContain("fetchContractLifecycleLedger(");
    expect(source).toContain("loadFormalProjects()");
    expect(contractStatusFilterOptions.some((o) => o.value === "effective")).toBe(true);
    const codeCol = contractLedgerColumns.find((col) => col.colKey === "contractNo");
    expect(codeCol?.ellipsis).not.toBe(true);
    expect(Number(codeCol?.width)).toBeGreaterThanOrEqual(176);
  });

  it("migrates ContractWorkbenchClassificationHub to JgLedgerCard + JgFilterBar V2 + JgLedgerTable with clickable codes and no ellipsis", () => {
    const source = readPage("./components/ContractWorkbenchClassificationHub.vue");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain('filter-mode="client-all"');
    expect(source).not.toContain("刷新分类数据");
    expect(source).not.toContain("hover-shadow");
    expect(source).not.toContain("ellipsis: true");
    expect(source).not.toContain("result.unshift(");
    expect(source).toContain('key: "reference", label: "合同编号"');
    expect(source).toContain('key: "contractCode", label: "业主主合同编号"');
    expect(source).toContain('key: "initiatorName", label: "经办人"');
    expect(source).toContain('key: "recordedByName", label: "经办人"');
    expect(source).toContain('key: "createdAt", label: "创建时间"');
    expect(source).toContain(':label="row.reference || \'—\'"');
    expect(source).toContain(':label="row.contractCode || \'—\'"');
  });

  it("migrates PaymentListPage to JgLedgerCard + JgFilterBar V2 + JgLedgerTable with expanded core columns and date @change", () => {
    const source = readPage("../payments/PaymentListPage.vue");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain('filter-mode="server"');
    expect(source).not.toContain("<BusinessTableToolbar");
    expect(source).toContain(":show-search-button=\"true\"");
    expect(source).toContain(":show-reset=\"true\"");
    expect(source).not.toContain("恢复默认 8 列");
    expect(defaultPaymentLedgerColumnKeys).toEqual([
      "paymentNo",
      "project",
      "contractName",
      "paymentMatter",
      "counterparty",
      "initiatorName",
      "requestedAmount",
      "paidAmountCents",
      "approvalStatus",
      "paymentStatus",
      "pendingOwner",
      "createdAt"
    ]);
    expect(paymentLedgerColumns.every((col) => col.ellipsis !== true)).toBe(true);
    const paymentNoCol = paymentLedgerColumns.find((col) => col.colKey === "paymentNo");
    expect(paymentNoCol?.ellipsis).not.toBe(true);
    expect(Number(paymentNoCol?.width)).toBeGreaterThanOrEqual(184);
    const datePickerMatches = source.match(/<t-date-picker[\s\S]*?\/>/g) ?? [];
    expect(datePickerMatches.length).toBe(2);
    for (const picker of datePickerMatches) {
      expect(picker).toContain('@change="applyPaymentFilters"');
    }
  });

  it("migrates ApprovalCenterPage to JgLedgerCard + JgFilterBar V2 + JgLedgerTable and preserves newTab rules", () => {
    const source = readPage("../approval-center/ApprovalCenterPage.vue");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('filter-mode="client-all"');
    expect(source).toContain(':new-tab="resolveRowNewTab(row)"');
    expect(source).toContain('label="查看原单"');
    expect(source).not.toContain("打开原单及附件");
  });

  it("migrates ApprovalDocumentsPage to JgLedgerCard + JgFilterBar V2 with 6-param server filtering", () => {
    const source = readPage("../approval-center/ApprovalDocumentsPage.vue");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain('filter-mode="server"');
    expect(source).toContain(":show-search-button=\"true\"");
    expect(source).toContain("fetchProjects");
    expect(source).toContain("buildServerQuery");
    expect(source).toContain("query.keyword");
    expect(source).toContain("query.docType");
    expect(source).toContain("query.projectId");
    expect(source).toContain("query.applicant");
    expect(source).toContain("query.dateFrom");
    expect(source).toContain("query.dateTo");
    expect(source).toContain('label="查看原单"');
    expect(source).toContain(':new-tab="true"');
  });

  it("migrates HomePage to JgLedgerCard + JgFilterBar V2 + JgLedgerTable with 12 untruncated default columns", () => {
    const source = readPage("../home/HomePage.vue");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('filter-mode="client-all"');
    expect(source).not.toContain("ellipsis: true");
    const defaultCols = HOME_WORK_ITEM_COLUMNS.filter((col) => col.defaultVisible !== false);
    expect(defaultCols).toHaveLength(12);
    expect(HOME_WORK_ITEM_COLUMNS.every((col) => col.ellipsis !== true)).toBe(true);
    const businessCodeCol = HOME_WORK_ITEM_COLUMNS.find((col) => col.key === "businessCode");
    const projectNameCol = HOME_WORK_ITEM_COLUMNS.find((col) => col.key === "projectName");
    expect(Number(businessCodeCol?.defaultWidth)).toBeGreaterThanOrEqual(176);
    expect(Number(projectNameCol?.defaultWidth)).toBeGreaterThanOrEqual(230);
  });
});

describe("PR-P1-1 core flow button hierarchy, loading guards, and bug fixes", () => {
  it("enforces theme='primary' on core primary submission and approval buttons", () => {
    expect(readPage("../payments/PaymentDetailPage.vue")).toContain(
      "<JgInlineApprovalPanel"
    );
    expect(readPage("../payments/PaymentDetailPage.vue")).toContain(
      'approve-label="通过"'
    );
    expect(readPage("./SignedContractChanges.vue")).toContain(
      ":theme=\"decision === 'reject' ? 'danger' : 'primary'\""
    );
    expect(readPage("./SignedContractChanges.vue")).toMatch(
      /theme="primary"[\s\S]{0,80}提交合同部主管复核/
    );
    const archiveDirect = readPage("./ContractSignedArchiveSection.vue");
    expect(archiveDirect).toContain('v-if="canSeal" theme="primary"');
    expect(archiveDirect).toContain('v-if="canArchive" theme="primary"');
    const archiveDual = readPage("./ContractSignedArchiveDualReviewSection.vue");
    expect(archiveDual).toContain('v-if="canDirectorConfirm" theme="primary"');
    expect(archiveDual).toContain('<t-button theme="primary" :loading="busy" :disabled="externalBusy" @click="openSubmitDialog">');
    expect(archiveDual).toContain('<t-button theme="primary" type="submit" :loading="busy" :disabled="!submitMatching">');
    expect(archiveDual).toContain('<t-button theme="primary" type="submit" :loading="busy" :disabled="!directorMatching">');
    const workCompletion = readPage("./ContractWorkCompletionSection.vue");
    expect(workCompletion).toMatch(/theme="primary"[\s\S]{0,80}保存履约草稿/);
    expect(workCompletion).toMatch(/theme="primary"[\s\S]{0,80}通过确认/);
    expect(workCompletion).toMatch(/theme="primary"[\s\S]{0,80}保存修订/);
    const taxFacts = readPage("./EffectiveContractTaxFacts.vue");
    expect(taxFacts).toMatch(/theme="primary"[\s\S]{0,200}保存或提交复核/);
    expect(taxFacts).toMatch(/theme="primary"[\s\S]{0,200}确认更正/);
    expect(taxFacts).toMatch(/theme="danger"[\s\S]{0,200}驳回/);
    expect(readPage("../login/ForgotPasswordPage.vue")).toMatch(/theme="primary"[\s\S]{0,200}保存新密码/);
    expect(readPage("../login/EmployeeRegisterPage.vue")).toMatch(/theme="primary"[\s\S]{0,200}提交入职申请/);
    expect(readPage("../payments/RegisteredPaymentExecutionPanel.vue")).toMatch(
      /theme="primary"[\s\S]{0,200}办理实付登记/
    );
  });

  it("enforces loading states on downloads and removes forbidden static refresh buttons", () => {
    const extDetail = readPage("./ExternalContractDetailPage.vue");
    expect(extDetail).toContain(':loading="downloadingApprovalPdf"');
    expect(extDetail).toContain("<JgInlineFileGallery");

    const globalSearch = readPage("../search/GlobalSearchPage.vue");
    expect(globalSearch).toContain(':loading="loading"');
    expect(globalSearch).toContain("查询");
    expect(globalSearch).toContain('label="查看详情"');
    expect(globalSearch).not.toContain('label="打开"');

    const basisPanel = readPage("../payments/SignedSettlementPaymentBasisPanel.vue");
    expect(basisPanel).toContain("<JgInlineFileGallery");

    const overviewSection = readPage("./components/ContractDetailOverviewSection.vue");
    expect(overviewSection).toContain(':loading="documentBusy && activeDocumentKey === `${file.id}:download`"');

    const recoveryPanel = readPage("../settlements/components/SettlementRecoveryLedgerPanel.vue");
    expect(recoveryPanel).toContain(':loading="downloadBusy && activeDownloadFileId === row.evidenceFileId"');

    expect(readPage("../settlements/SettlementDetailPage.vue")).not.toMatch(/>\s*刷新\s*<\/t-button>/);
    expect(readPage("../payments/PaymentDetailPage.vue")).not.toMatch(/>\s*刷新\s*<\/t-button>/);
    expect(readPage("./ContractTakeoverPage.vue")).not.toMatch(/>\s*刷新\s*<\/t-button>/);
    expect(readPage("./SignedContractRecordPage.vue")).not.toContain("刷新项目");
    expect(readPage("../payments/RegisteredPaymentExecutionPanel.vue")).not.toContain("刷新共享待办");
  });

  it("enforces unique button copy dictionary across settlement/contract forms", () => {
    const signedSettlement = readPage("../settlements/SignedContractSettlementPage.vue");
    expect(signedSettlement).toContain('label="返回结算工作台"');
    expect(signedSettlement).toContain("保存草稿");
    expect(signedSettlement).not.toMatch(/>\s*存草稿\s*<\/t-button>/);

    const extCreate = readPage("./ExternalContractCreatePage.vue");
    expect(extCreate).toContain("保存草稿");
    expect(extCreate).not.toContain("仅保存草稿");
    expect(extCreate).toContain(':disabled="saving || uploadingFile"');
    expect(extCreate).toContain('accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg"');
    expect(extCreate).toContain("Excel");

    const histDraft = readPage("../settlements/HistoricalSettlementDraftPage.vue");
    expect(histDraft).toContain("返回结算工作台");
    expect(histDraft).not.toContain("返回结算台账");
    expect(histDraft).toContain('align: "right"');
  });
});
