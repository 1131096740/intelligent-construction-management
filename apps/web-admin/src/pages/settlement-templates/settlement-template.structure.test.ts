import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { settlementTemplateAdminRoleKeys } from "../../routes/route-records";

const routes = readFileSync(new URL("../../routes/route-records.ts", import.meta.url), "utf8");
const listPage = readFileSync(new URL("./SettlementTemplateListPage.vue", import.meta.url), "utf8");
const editorPage = readFileSync(new URL("./SettlementTemplateEditorPage.vue", import.meta.url), "utf8");
const api = readFileSync(new URL("../../api/settlement-template-workbench.api.ts", import.meta.url), "utf8");
const coreApi = readFileSync(new URL("../../api/core-flow-read.api.ts", import.meta.url), "utf8");
const coreTypes = readFileSync(new URL("../../api/core-flow-read.types.ts", import.meta.url), "utf8");
const businessOptions = readFileSync(
  new URL("../contracts/contract-business-options.config.ts", import.meta.url),
  "utf8"
);

describe("settlement template governance structure", () => {
  it("guards list, new and editor routes with global governance positions", () => {
    expect(routes).toContain('path: "结算模板库"');
    expect(routes).toContain('path: "结算模板库/新建"');
    expect(routes).toContain('path: "结算模板库/:templateId"');
    expect(routes).toContain("requiredGlobalRoleKeys: settlementTemplateAdminRoleKeys");
    expect(settlementTemplateAdminRoleKeys).toEqual(["contract_director"]);
    expect(editorPage).toContain("const isCreateMode = computed(() => !route.params.templateId)");
  });

  it("uses TDesign governance controls and presents reports without raw JSON or file identifiers", () => {
    expect(listPage).toContain("<JgLedgerTable");
    expect(listPage).toContain("useTablePreferences");
    expect(listPage).toContain("JgLedgerSummaryCell");
    expect(listPage).toContain("JgBusinessRecordLink");
    expect(editorPage).toContain("<t-upload");
    expect(editorPage).toContain('theme="file-input"');
    expect(editorPage).toContain("inspectionReport.blockingErrors");
    expect(editorPage).not.toContain("<pre");
    expect(editorPage).not.toContain("{{ JSON.stringify");
    expect(editorPage).not.toContain("xlsxFileId }}");
    expect(editorPage).not.toContain("previewXlsxFileId");
  });

  it("keeps horizontal table scrolling local and stacks the inspection and preview cards", () => {
    expect(listPage).toContain("jg-responsive-ledger");
    expect(listPage).toContain("jg-table-region--standard");
    expect(listPage).toContain('scroll-mode="viewport"');
    expect(listPage).not.toContain(':horizontal-scroll-affixed-bottom="true"');
    expect(editorPage).toContain("jg-responsive-workspace");
    expect(editorPage).toContain('class="inspection-layout jg-workspace-scroll"');
    expect(editorPage).not.toContain("jg-workspace-scroll__content--compact");
    expect(listPage).not.toContain("@media (max-width:");
    expect(editorPage).toContain("@container jg-page (max-width: 680px)");
    expect(editorPage).toContain("@media (max-width: 767px)");
  });

  it("downloads previews only through an audited ticket helper", () => {
    expect(api).toContain("/download-ticket");
    expect(api).toContain("downloadReason");
    expect(api).toContain("await apiFetch(ticket.downloadUrl)");
    expect(editorPage).not.toContain(":href=");
    expect(editorPage).not.toContain("downloadUrl");
  });

  it("preserves the template version requirement in the legacy settlement create client", () => {
    expect(coreApi).toContain('export * from "./core-flow-read.types"');
    expect(coreTypes).toContain("settlementTemplateVersionId: string;");
    expect(coreTypes).not.toContain("settlementTemplateVersionId?: string;");
    expect(businessOptions).not.toContain("buildSettlementCreatePayload");
    expect(businessOptions).not.toContain("amountYuan");
  });

  it("uses server lifecycle actions and revision CAS for settlement template drafts", () => {
    expect(editorPage).toContain("<BusinessDraftAction");
    expect(editorPage).toContain("currentVersion.availableActions ?? []");
    expect(editorPage).toContain("discardSettlementTemplateVersion");
    expect(editorPage).toContain("expectedRevision: version.draftRevision");
    expect(editorPage).toContain("getSettlementTemplate(templateId, true)");
  });

  it("protects unsaved rules, files and version switching", () => {
    expect(editorPage).toContain("useUnsavedChangesGuard");
    expect(editorPage).toContain("leaveGuard.requestClose()");
    expect(editorPage).toContain("<SensitiveActionDialog");
    expect(editorPage).toContain('@change="selectVersion"');
  });
});
