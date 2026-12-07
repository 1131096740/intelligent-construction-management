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
    expect(shell).not.toMatch(/<t-drawer\b/i);
  });

  it("removes all business <t-drawer> usages across P1 settlement, funds, procurement, and contract panels", () => {
    const p1Files = [
      "pages/settlements/SettlementWorkbenchPage.vue",
      "pages/fund-executions/FundExecutionWorkbenchPage.vue",
      "pages/fund-movements/CompanyTransferPage.vue",
      "pages/fund-movements/CompanyTransferOriginalDebtCorrections.vue",
      "pages/general-procurement/components/ProcurementDraftDrawer.vue",
      "pages/general-procurement/components/LegacyProcurementDraftDrawer.vue",
      "pages/spot-procurement/components/PaymentApprovalDrawer.vue",
      "pages/spot-procurement/components/PaymentExecutionDrawer.vue",
      "components/ContractRelationshipLedger.vue",
      "components/UpwardContractAmountPanel.vue",
      "components/ContractProxyExecutionPanel.vue",
      "components/ContractEconomicReviewPanel.vue",
      "components/ContractBankVerificationPanel.vue",
      "components/ContractTemplateUsagePreviewDrawer.vue"
    ];

    for (const file of p1Files) {
      const source = readSource(file);
      expect(source, file).not.toMatch(/<t-drawer\b/i);
      expect(source, file).not.toMatch(/<Drawer\b/);
      expect(source, file).toContain("JgFullscreenActionPage");
    }
  });
});
