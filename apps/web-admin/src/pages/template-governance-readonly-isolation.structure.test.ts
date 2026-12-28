import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) => {
  const url = new URL(relativePath, import.meta.url);
  return existsSync(url) ? readFileSync(url, "utf8") : "";
};

const routes = read("../routes/route-records.ts");
const readonlyPages = [
  "./contract-templates/ContractTemplateReadonlyListPage.vue"
];
const readonlySources = readonlyPages.map(read);
const combined = readonlySources.join("\n");

const mutationWrappers = [
  "createContractBusinessScenario",
  "createContractScenarioMapping",
  "updateContractBusinessScenario",
  "updateContractScenarioMapping",
  "cloneContractTemplateVersion",
  "cloneLayoutTemplateVersion",
  "createContractNumberRule",
  "createContractTemplate",
  "createLayoutTemplate",
  "createStandardClause",
  "discardContractTemplateVersion",
  "discardLayoutTemplateVersion",
  "discardStandardClauseVersion",
  "inspectLayoutTemplateVersion",
  "publishContractTemplateVersion",
  "publishLayoutTemplateVersion",
  "publishStandardClauseVersion",
  "queueLayoutTemplatePreview",
  "stopContractNumberRule",
  "submitContractTemplateVersion",
  "submitLayoutTemplateVersion",
  "submitStandardClauseVersion",
  "updateContractNumberRule",
  "updateContractTemplateVersion",
  "updateLayoutTemplateVersion",
  "uploadPrivateFile",
  "cloneSettlementTemplateVersion",
  "createSettlementTemplate",
  "discardSettlementTemplateVersion",
  "downloadSettlementTemplatePreview",
  "generateSettlementTemplatePreview",
  "inspectSettlementTemplateVersion",
  "publishSettlementTemplateVersion",
  "stopSettlementTemplateVersion",
  "submitSettlementTemplateVersion",
  "updateSettlementTemplateVersion"
];

describe("template governance separates public reading and role-bound maintenance", () => {
  it("keeps the retained reading routes and restricts each editor route", () => {
    for (const page of readonlyPages) {
      expect(routes).toContain(page.replace(/^\.\//, "../pages/"));
    }
    const authorizedEditors = [...routes.matchAll(
      /\{\s*path: "([^"]+)",\s*component: \(\) => import\("\.\.\/pages\/(?:contract-templates|settlement-templates)\/(LayoutTemplateManagementPage|LayoutTemplateEditorPage|SettlementTemplateEditorPage)\.vue"\),\s*meta: \{ accessMode: "role_scoped", requiredGlobalRoleKeys: (\["contract_director"\]|settlementTemplateAdminRoleKeys), title: "[^"]+"(?:,\s*activeNavigationPath: "[^"]+")? \}\s*\}/gu
    )];
    expect(authorizedEditors).toEqual([]);
    const legacyRoutes = routes;
    expect(legacyRoutes).not.toMatch(
      /ContractScenarioGovernancePage|ContractTemplateEditorPage|LayoutTemplateManagementPage|LayoutTemplateEditorPage|ContractNumberRulePage|ContractTemplateListPage|StandardClauseLibraryPage|SettlementTemplateEditorPage/
    );
  });

  it("keeps mutations out of the retained template reading page and gates the rich template studio", () => {
    const [templateList] = readonlySources;
    expect(templateList).toContain('<ContractRichTemplateStudioPanel v-if="canManageRichTemplates"');
    expect(templateList).toContain('role === "contract_director" || role === "super_admin"');
    for (const wrapper of mutationWrappers) {
      expect(combined).not.toContain(wrapper);
    }
  });
});
