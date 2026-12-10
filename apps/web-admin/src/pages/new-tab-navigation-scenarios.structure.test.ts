import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(new URL("..", import.meta.url).pathname);

function readSrc(relativePath: string): string {
  return readFileSync(path.join(srcRoot, relativePath), "utf8");
}

function collectNonWageSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      if (entry === "wage" || entry === "__tests__") continue;
      results.push(...collectNonWageSourceFiles(fullPath));
    } else if (
      (entry.endsWith(".ts") || entry.endsWith(".vue")) &&
      !entry.endsWith(".test.ts")
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("Issue #670 — 6-scenario default new-tab navigation & brand-unity invariants", () => {
  it("Scenario 1: all primary ledgers and ProjectOperatingOverviewPage penetrate to full detail pages in new tab", () => {
    const ledgerFiles = [
      "pages/contracts/ContractListPage.vue",
      "pages/contracts/ContractTakeoverPage.vue",
      "pages/contracts/components/FullContractLedgerPanel.vue",
      "pages/contracts/components/ContractWorkbenchClassificationHub.vue",
      "components/ContractRelationshipLedger.vue",
      "pages/settlements/SettlementListPage.vue",
      "pages/settlements/SignedSettlementLedgerPage.vue",
      "pages/settlements/HistoricalSettlementDraftPage.vue",
      "pages/payments/PaymentListPage.vue",
      "pages/expense-claims/ExpenseClaimWorkbenchPage.vue",
      "pages/spot-procurement/SpotProcurementWorkbenchPage.vue",
      "pages/spot-procurement/SpotProcurementPaymentWorkbenchPage.vue",
      "pages/spot-procurement/SpotProcurementReceiptWorkbenchPage.vue",
      "pages/general-procurement/GeneralProcurementWorkbenchPage.vue",
      "pages/temporary-contract-advances/TemporaryContractAdvanceListPage.vue",
      "pages/funds/FundsWorkbenchPage.vue",
      "pages/funds/components/FundAccountLedgerPanel.vue",
      "pages/fund-flow/FundFlowPage.vue",
      "pages/fund-movements/FundMovementPage.vue",
      "pages/payable-settlements/PayableSettlementWorkbenchPage.vue",
      "pages/other-project-payment/OtherProjectPaymentPage.vue",
      "pages/corrections/FinancialCorrectionEntryPage.vue",
      "pages/business-parties/BusinessPartyListPage.vue",
      "pages/delegations/DelegationListPage.vue",
      "pages/projects/ProjectOperatingOverviewPage.vue",
      "pages/projects/components/ProjectContractsTabPanel.vue"
    ];

    for (const file of ledgerFiles) {
      const source = readSrc(file);
      expect(source, `${file} should use JgBusinessRecordLink`).toContain("<JgBusinessRecordLink");
    }

    const overview = readSrc("pages/projects/ProjectOperatingOverviewPage.vue");
    expect(overview).toContain('business-type="contract"');
    expect(overview).toContain(':record-id="row.contractKey"');
    expect(overview).toContain("openRouteInNewTab(router, projectExpenseApprovalDetailPath");
    expect(overview).toContain("openRouteInNewTab(router, path)");
  });

  it("Scenario 2: HomePage, ApprovalCenterPage, ApprovalDocumentsPage, and WorkItemNotifications open todos in new tab and refresh on return focus", () => {
    const home = readSrc("pages/home/HomePage.vue");
    const homeGroups = readSrc("pages/home/HomeActionGroups.vue");
    const approvalCenter = readSrc("pages/approval-center/ApprovalCenterPage.vue");
    const approvalNav = readSrc("pages/approval-center/approval-center-navigation.ts");
    const approvalDocs = readSrc("pages/approval-center/ApprovalDocumentsPage.vue");
    const notifications = readSrc("app/WorkItemNotifications.vue");

    expect(home).toContain("<JgBusinessRecordLink");
    expect(home).toContain("createReturnFocusRefreshController");
    expect(homeGroups).toContain("<JgBusinessRecordLink");
    expect(approvalCenter).toContain("<JgBusinessRecordLink");
    expect(approvalCenter).toContain("createReturnFocusRefreshController");
    expect(approvalNav).toContain("openRouteInNewTab");
    expect(approvalDocs).toContain("<JgBusinessRecordLink");
    expect(approvalDocs).toContain(".card-operation :deep(.jg-business-link)");
    expect(notifications).toContain("<JgBusinessRecordLink");
  });

  it("Scenario 3: detail pages and cross-domain panels open upstream/downstream business links in new tab", () => {
    const detailAndCrossLinkFiles = [
      "pages/contracts/ContractDetailPage.vue",
      "pages/contracts/components/ContractDetailFundsTab.vue",
      "pages/settlements/SettlementDetailPage.vue",
      "pages/payments/PaymentDetailPage.vue",
      "pages/payments/components/PaymentDetailRelatedAuditSection.vue",
      "pages/expense-claims/ExpenseClaimDetailPage.vue",
      "pages/expense-claims/components/ExpenseClaimNonLoanFundsCard.vue",
      "pages/spot-procurement/SpotProcurementDetailPage.vue",
      "pages/spot-procurement/SpotProcurementPaymentDetailPage.vue",
      "pages/general-procurement/GeneralProcurementDetailPage.vue",
      "pages/temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue",
      "pages/funds/OfflinePaidBackfillDetailPage.vue",
      "components/ActualPurchaseBatchPanel.vue",
      "components/ContractFinancialBalances.vue",
      "components/UpwardReceiptMatchPanel.vue",
      "components/CompanyBankEventSelect.vue"
    ];

    for (const file of detailAndCrossLinkFiles) {
      const source = readSrc(file);
      expect(
        source.includes("<JgBusinessRecordLink") || source.includes("openRouteInNewTab"),
        `${file} should open cross-document links in a new tab`
      ).toBe(true);
    }

    expect(readSrc("components/ContractProxyExecutionPanel.vue")).toContain("openRouteInNewTab");
    expect(readSrc("components/PublicCashCustodianSetupAlert.vue")).toContain("openRouteInNewTab");
  });

  it("Scenario 4: GlobalSearchPage, ArchiveListPage, and AuditLogPage penetrate to business records in new tab", () => {
    const search = readSrc("pages/search/GlobalSearchPage.vue");
    const archives = readSrc("pages/archives/ArchiveListPage.vue");
    const audit = readSrc("pages/audit/AuditLogPage.vue");

    expect(search).toContain("<JgBusinessRecordLink");
    expect(search).toContain(':to="row.targetPath"');
    expect(search).toContain('appearance="mobile-primary"');

    expect(archives).toContain("<JgBusinessRecordLink");
    expect(archives).toContain("resolveArchiveBusinessRecordRoute");
    expect(archives).toContain('business-type="contract"');

    expect(audit).toContain("<JgBusinessRecordLink");
    expect(audit).toContain("resolveAuditBusinessRoute");
  });

  it("Scenario 5: standalone PDF/file readers support opening in a new tab with noopener,noreferrer and zero legacy window.open leaks exist", () => {
    expect(readSrc("lib/pdf-print.ts")).toContain("openUrlInNewTab");
    expect(readSrc("pages/approval-center/ApprovalDocumentPreview.vue")).toContain("openBlobInNewTab");
    expect(readSrc("pages/approval-center/ApprovalDocumentPreview.vue")).toContain("新标签页阅读");
    expect(readSrc("components/approval/ApprovalDocumentDownload.vue")).toContain("openBlobInNewTab");
    expect(readSrc("components/approval/ApprovalDocumentDownload.vue")).toContain("新标签页阅读");
    expect(readSrc("components/files/PrivatePdfActions.vue")).toContain("openBlobInNewTab");
    expect(readSrc("components/files/PrivatePdfActions.vue")).toContain("新标签页阅读");
    expect(readSrc("pages/expense-claims/components/ExpenseClaimAttachmentGallery.vue")).toContain("openBlobInNewTab");
    expect(readSrc("pages/expense-claims/components/ExpenseClaimAttachmentGallery.vue")).toContain("新标签页阅读");

    const allSourceFiles = collectNonWageSourceFiles(srcRoot);
    for (const filePath of allSourceFiles) {
      const rel = path.relative(srcRoot, filePath);
      if (rel === "lib/new-tab-navigation.ts") continue;
      const content = readFileSync(filePath, "utf8");
      const matches = content.match(/window\.open\([^)]*\)/gu) ?? [];
      for (const match of matches) {
        expect(match, `window.open in ${rel} must include noopener,noreferrer`).toContain("noopener,noreferrer");
      }
    }
  });

  it("Scenario 6: full-page create entry triggers open in new tab across launchers, empty states, and toolbars", () => {
    expect(readSrc("components/BusinessLauncher.vue")).toContain("<JgBusinessRecordLink");
    expect(readSrc("components/EmptyBusinessState.vue")).toContain("<JgBusinessRecordLink");
    expect(readSrc("pages/contracts/ContractListPage.vue")).toContain('openRouteInNewTab(router, "/合同工作台/新建")');
    expect(readSrc("pages/payments/PaymentListPage.vue")).toContain(":to=\"createWorkbenchLocation\"");
    expect(readSrc("pages/expense-claims/ExpenseClaimWorkbenchPage.vue")).toContain(":to=\"createClaimLocation\"");
    expect(readSrc("pages/business-parties/BusinessPartyListPage.vue")).toContain("新建合作单位");
    expect(readSrc("pages/contract-templates/LayoutTemplateManagementPage.vue")).toContain('to="/合同模板库/版式/new/维护"');
    expect(readSrc("pages/settlement-templates/SettlementTemplateListPage.vue")).toContain('to="/结算模板工作台/新建"');
    expect(readSrc("pages/contracts/SignedContractRecordPage.vue")).toContain('to="/合同工作台/新建"');
    expect(readSrc("pages/funds/FundsWorkbenchPage.vue")).toContain("registerConstructionPayment");
  });

  it("Same-tab guardrail: left sidebar navigation and auth pages strictly stay in the current tab", () => {
    const sidebar = readSrc("components/BusinessNavigation.vue");
    const login = readSrc("pages/login/LoginPage.vue");
    const authShell = readSrc("pages/login/AuthPageShell.vue");

    for (const [name, source] of [
      ["BusinessNavigation.vue", sidebar],
      ["LoginPage.vue", login],
      ["AuthPageShell.vue", authShell]
    ] as const) {
      expect(source, `${name} must stay same-tab`).not.toContain('target="_blank"');
      expect(source, `${name} must not import JgBusinessRecordLink`).not.toContain("JgBusinessRecordLink");
      expect(source, `${name} must not call openRouteInNewTab`).not.toContain("openRouteInNewTab");
    }
  });
});
