import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readPage = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

const partyEditor = readPage("./business-parties/BusinessPartyEditorPage.vue");
const expenseDetail = readPage("./projects/ProjectExpenseApprovalDetailPage.vue");
const projectOverview = readPage("./projects/ProjectOperatingOverviewPage.vue");
const settings = readPage("./settings/SettingsPage.vue");

describe("responsive forms and detail pages", () => {
  it("uses content-container reflow with paired @media (max-width: 767px) mobile fallbacks", () => {
    expect(partyEditor).toContain("jg-responsive-flow");
    expect(settings).toContain("jg-responsive-flow");
    expect(expenseDetail).toContain("jg-responsive-detail");
    expect(projectOverview).toContain("jg-responsive-detail");

    for (const source of [partyEditor, settings, expenseDetail, projectOverview]) {
      expect(source).toContain("@container jg-page");
      expect(source).toContain("@media (max-width: 767px)");
      expect(source).not.toMatch(/overflow-x\s*:\s*(?:auto|scroll)/u);
    }
  });

  it("keeps the party history table local while maintenance and page header reflow", () => {
    expect(partyEditor).toContain("jg-table-region jg-table-region--standard");
    expect(partyEditor).toContain("<JgLedgerTable");
    expect(partyEditor).not.toContain(':horizontal-scroll-affixed-bottom="true"');
    expect(partyEditor).toContain("@container jg-page (max-width: 620px)");
    expect(partyEditor).toContain("getBusinessPartyMaintenanceCapability");
  });

  it("keeps all project data tables as separate shared scroll owners", () => {
    const executivePanel = readPage("./projects/components/ProjectExecutiveSummaryPanel.vue");
    const operationsTab = readPage("./projects/components/ProjectUpstreamAndExpenseTab.vue");
    const drilldownPanel = readPage("./projects/components/ProjectContractDrilldownTable.vue");
    const costAttributionPanel = readPage("./projects/components/ProjectPublicCashCostAttributionPanel.vue");

    expect(executivePanel.match(/jg-table-region/g)?.length).toBeGreaterThanOrEqual(1);
    expect(operationsTab.match(/jg-table-region/g)?.length).toBeGreaterThanOrEqual(2);
    expect(drilldownPanel).toContain("jg-table-region");
    expect(costAttributionPanel.match(/jg-table-region/g)?.length).toBeGreaterThanOrEqual(2);

    for (const panelSource of [projectOverview, executivePanel, operationsTab, drilldownPanel, costAttributionPanel]) {
      expect(panelSource).not.toMatch(/min-width\s*:\s*(?:1180|920)px/u);
      expect(panelSource).not.toMatch(/overflow-x\s*:\s*(?:auto|scroll)/u);
    }
  });

  it("reflows settings and expense facts without hiding fields or actions", () => {
    expect(settings).toContain("@container jg-page (max-width: 840px)");
    expect(settings).toContain(".account-grid");
    expect(settings).toContain(".dictionary-grid");
    expect(expenseDetail).toContain(".summary-grid");
    expect(expenseDetail).toContain(".review-buttons");
  });
});
