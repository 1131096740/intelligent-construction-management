import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readPage = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("Wave 5C mobile JgMobileRecordCard & UI governance", () => {
  const wideTablePages = [
    {
      name: "GlobalInvoiceWorkbenchPage",
      path: "./clearing/GlobalInvoiceWorkbenchPage.vue",
      desktopTable: "<JgLedgerTable"
    },
    {
      name: "ContractLegacyDebtOffsetListPage",
      path: "./contracts/ContractLegacyDebtOffsetListPage.vue",
      desktopTable: "<t-table"
    },
    {
      name: "TemporaryContractAdvanceListPage",
      path: "./temporary-contract-advances/TemporaryContractAdvanceListPage.vue",
      desktopTable: "<JgLedgerTable"
    },
    {
      name: "ArchiveListPage",
      path: "./archives/ArchiveListPage.vue",
      desktopTable: "<JgLedgerTable"
    },
    {
      name: "ApprovalDocumentsPage",
      path: "./approval-center/ApprovalDocumentsPage.vue",
      desktopTable: "<JgLedgerTable"
    },
    {
      name: "ProjectsOverviewComparisonTab",
      path: "./finance-reports/components/ProjectsOverviewComparisonTab.vue",
      desktopTable: "<JgLedgerTable"
    },
    {
      name: "FundAccountLedgerPanel",
      path: "./funds/components/FundAccountLedgerPanel.vue",
      desktopTable: "<JgLedgerTable"
    },
    {
      name: "GlobalSearchPage",
      path: "./search/GlobalSearchPage.vue",
      desktopTable: "<JgLedgerTable"
    },
    {
      name: "DelegationListPage",
      path: "./delegations/DelegationListPage.vue",
      desktopTable: "<JgLedgerTable"
    }
  ] as const;

  it.each(wideTablePages)(
    "$name preserves desktop table while adopting JgMobileRecordCard and eliminating raw t-tag / native button / t-drawer",
    ({ path, desktopTable }) => {
      const source = readPage(path);
      expect(source).toContain(desktopTable);
      expect(source).toContain("<JgMobileRecordCard");
      expect(source).toContain("<JgStatusTag");
      expect(source).not.toContain("<t-tag");
      expect(source).not.toMatch(/<button\b/i);
      expect(source).not.toContain("<t-drawer");
    }
  );

  it("FundAccountsPage and CompanyTransferPage adopt JgStatusTag, eliminate raw t-tag/t-drawer/button, and preserve pool summary & mobile cards", () => {
    const fundAccounts = readPage("./funds/FundAccountsPage.vue");
    expect(fundAccounts).toContain('data-testid="fund-accounts-pool-summary"');
    expect(fundAccounts).toContain("<JgMetricStrip");
    expect(fundAccounts).not.toContain("<t-tag");
    expect(fundAccounts).not.toMatch(/<button\b/i);
    expect(fundAccounts).not.toContain("<t-drawer");

    const companyTransfer = readPage("./fund-movements/CompanyTransferPage.vue");
    expect(companyTransfer).toContain("<JgFilterBar");
    expect(companyTransfer).toContain("<JgMobileRecordCard");
    expect(companyTransfer).toContain("<JgPartyPair");
    expect(companyTransfer).not.toContain("<t-tag");
    expect(companyTransfer).not.toMatch(/<button\b/i);
    expect(companyTransfer).not.toContain("<t-drawer");
  });
});
