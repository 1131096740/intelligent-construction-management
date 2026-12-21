import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(__dirname, "..");

function readSource(relativePath: string) {
  return readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("Issue #487 P1 full-screen action pages replace core business drawers", () => {
  it("provides a shared full-screen shell aligned with mobile visualViewport safety", () => {
    const shell = readSource("components/JgFullscreenActionPage.vue");
    expect(shell).toContain("<Teleport to=\"body\">");
    expect(shell).toContain("<JgActionPageShell");
    expect(shell).toContain("var(--jg-visible-top, 0px)");
    expect(shell).toContain("var(--jg-visible-height, 100dvh)");
    expect(shell).toContain("handleDocumentKeydown");
    expect(shell).toContain("hasVisibleHigherOverlay");
    expect(shell).toContain("dirty?: boolean");
    expect(shell).toContain("confirmDiscardVisible");
    expect(shell).toContain("attach=\"body\"");
    expect(shell).not.toMatch(/<t-drawer\b/i);
  });

  it("removes all business <t-drawer> usages across fullscreen action pages and migrated JgSlideDrawer components", () => {
    const fullscreenFiles = [
      "pages/fund-executions/FundExecutionWorkbenchPage.vue",
      "pages/fund-movements/CompanyTransferPage.vue",
      "pages/fund-movements/CompanyTransferOriginalDebtCorrections.vue",
      "components/ContractRelationshipLedger.vue",
      "components/UpwardContractAmountPanel.vue",
      "components/ContractProxyExecutionPanel.vue",
      "components/ContractEconomicReviewPanel.vue",
      "components/ContractBankVerificationPanel.vue",
      "pages/projects/components/AffiliateBusinessLedgerPanel.vue",
      "pages/projects/components/AffiliateCompanyContractPanel.vue",
      "pages/organization/components/EmployeeApplicationsCard.vue"
    ];
    const slideDrawerFiles = [
      "pages/general-procurement/components/ProcurementDraftDrawer.vue",
      "pages/general-procurement/components/LegacyProcurementDraftDrawer.vue",
      "pages/spot-procurement/components/PaymentExecutionDrawer.vue",
      "pages/projects/components/ConstructionEnterprisePaidDrawer.vue",
      "pages/projects/components/ConstructionEnterpriseDeductionDrawer.vue",
      "pages/projects/components/ProjectRosterChangeDrawer.vue",
      "pages/company-entities/components/CompanyEntityFormDrawer.vue",
      "pages/company-entities/components/CompanyEntityHistoryDrawer.vue",
      "pages/organization/components/PersonnelDetailsDrawer.vue",
      "pages/organization/components/OrganizationUserCreationDrawer.vue",
      "pages/organization/components/OrganizationDetailsDrawer.vue",
      "pages/organization/components/OrganizationRoleRemovalDrawer.vue",
      "pages/organization/components/OrganizationRoleAdditionDrawer.vue"
    ];

    for (const file of fullscreenFiles) {
      const source = readSource(file);
      expect(source, file).not.toMatch(/<t-drawer\b/i);
      expect(source, file).not.toMatch(/<Drawer\b/);
      expect(source, file).toContain("JgFullscreenActionPage");
    }

    for (const file of slideDrawerFiles) {
      const source = readSource(file);
      expect(source, file).not.toMatch(/<t-drawer\b/i);
      expect(source, file).not.toMatch(/<Drawer\b/);
      expect(source, file).not.toContain("JgFullscreenActionPage");
      expect(source, file).toContain("JgSlideDrawer");
    }
  });
});
