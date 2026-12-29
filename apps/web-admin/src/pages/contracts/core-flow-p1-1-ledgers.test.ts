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
  it("migrates ContractListPage to single-table Plan B unified workbench with JgLedgerCard + JgFilterBar V2 + JgLedgerTable and 4-view server filters", () => {
    const source = readPage("./ContractListPage.vue");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain('filter-mode="server"');
    expect(source).toContain(":show-search-button=\"true\"");
    expect(source).toContain(":show-reset=\"true\"");
    expect(source).toContain("@reset=\"resetContractFilters\"");
    expect(source).toContain("stageSelectOptions");
    expect(source).not.toContain('placeholder="输入合同状态"');
    expect(source).not.toContain("导出可见台账");
    expect(source).toContain("导出当前筛选");
    expect(source).toContain("列设置");
    expect(source).not.toContain("filterContractLedgerRows(");
    expect(source).toContain("fetchContractWorkbenchUnified(");
    expect(source).toContain("loadFormalProjects()");
    expect(contractStatusFilterOptions.some((o) => o.value === "effective")).toBe(true);
    const codeCol = contractLedgerColumns.find((col) => col.colKey === "contractNo");
    expect(codeCol?.ellipsis).not.toBe(true);
    expect(Number(codeCol?.width)).toBeGreaterThanOrEqual(176);
  });

  it("upgrades FullContractLedgerPanel to cross-linked formal ledger with JgFilterBar V2 + JgLedgerTable and clickable codes with no ellipsis", () => {
    const source = readPage("./components/FullContractLedgerPanel.vue");
    expect(source).toContain("<JgPageHeader");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain('filter-mode="server"');
    expect(source).not.toContain("hover-shadow");
    expect(source).not.toContain("ellipsis: true");
    expect(source).toContain('key: "reference", label: "合同编号"');
    expect(source).toContain('key: "initiatorName", label: "经办人"');
    expect(source).toContain('key: "createdAt", label: "创建时间"');
    expect(source).toContain(':label="row.reference || \'—\'"');
    expect(source).toContain("fetchContractLedgerCrossCounts");
  });

  it("migrates PaymentWorkbenchListPage & FullPaymentLedgerPanel to JgLedgerCard + JgFilterBar V2 + JgLedgerTable with expanded core columns and date @change", () => {
    const workbenchSource = readPage("../payments/PaymentWorkbenchListPage.vue");
    expect(workbenchSource).toContain("<JgLedgerCard");
    expect(workbenchSource).toContain("<JgFilterBar");
    expect(workbenchSource).toContain("<JgLedgerTable");
    expect(workbenchSource).toContain("useTablePreferences");
    expect(workbenchSource).toContain('filter-mode="server"');
    expect(workbenchSource).not.toContain("<BusinessTableToolbar");
    expect(workbenchSource).toContain(":show-search-button=\"true\"");
    expect(workbenchSource).toContain(":show-reset=\"true\"");
    expect(workbenchSource).not.toContain("恢复默认 8 列");
    expect(defaultPaymentLedgerColumnKeys).toEqual([
      "matterSummary",
      "counterparty",
      "requestedAmount",
      "initiatorName",
      "paymentStatus"
    ]);
    expect(paymentLedgerColumns.every((col) => col.ellipsis !== true)).toBe(true);
    const paymentNoCol = paymentLedgerColumns.find((col) => col.colKey === "paymentNo");
    expect(paymentNoCol?.ellipsis).not.toBe(true);
    expect(Number(paymentNoCol?.width)).toBeGreaterThanOrEqual(184);
    const datePickerMatches = workbenchSource.match(/<t-date-picker[\s\S]*?\/>/g) ?? [];
    expect(datePickerMatches.length).toBe(2);
    for (const picker of datePickerMatches) {
      expect(picker).toContain('@change="applyServerFilters"');
    }

    const fullLedgerSource = readPage("../payments/components/FullPaymentLedgerPanel.vue");
    expect(fullLedgerSource).toContain("<JgPageHeader");
    expect(fullLedgerSource).toContain("<JgFilterBar");
    expect(fullLedgerSource).toContain("<JgLedgerTable");
    expect(fullLedgerSource).toContain("useTablePreferences");
    expect(fullLedgerSource).toContain('filter-mode="server"');
    expect(fullLedgerSource).toContain("fetchPaymentLedgerCrossCounts");
    expect(fullLedgerSource).toContain("fetchContractRelationshipLedger");
  });

  it("migrates ApprovalCenterPage to JgLedgerCard + JgFilterBar V2 + JgLedgerTable and preserves newTab rules", () => {
    const source = readPage("../approval-center/ApprovalCenterPage.vue");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('filter-mode="client-all"');
    expect(source).toContain(':new-tab="true"');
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
    expect(archiveDirect).toMatch(/v-if="canSeal"\s+theme="primary"/);
    expect(archiveDirect).toMatch(/v-if="canArchive"\s+theme="primary"/);
    const archiveDual = readPage("./ContractSignedArchiveDualReviewSection.vue");
    expect(archiveDual).toMatch(/v-if="canDirectorConfirm"\s+theme="primary"/);
    expect(archiveDual).toMatch(/theme="primary"[\s\S]{0,120}@click="openUploadModal"/);
    expect(archiveDual).toMatch(/theme="primary"[\s\S]{0,120}type="submit"[\s\S]{0,120}:disabled="!submitMatching/);
    expect(archiveDual).toMatch(/theme="primary"[\s\S]{0,120}type="submit"[\s\S]{0,120}:disabled="!directorMatching"/);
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
    expect(extDetail).not.toContain("<ApprovalDocumentDownload");
    expect(extDetail).toContain("<ApprovalProgressPanel");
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
    expect(extCreate).toContain(':accept="CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT"');
    expect(extCreate).toContain("Excel");
  });
});
