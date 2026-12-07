import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("./SettlementWorkbenchPage.vue", import.meta.url), "utf8");
const participantSelect = readFileSync(
  new URL("./components/SettlementApprovalParticipantSelect.vue", import.meta.url),
  "utf8"
);
const counterpartyPanel = readFileSync(
  new URL("./components/SettlementCounterpartySignedPdfPanel.vue", import.meta.url),
  "utf8"
);
const pdfComparisonPanel = readFileSync(
  new URL("./components/SettlementPdfComparisonPanel.vue", import.meta.url),
  "utf8"
);
const state = readFileSync(new URL("./settlement-workbench.state.ts", import.meta.url), "utf8");
const routes = readFileSync(new URL("../../routes/route-records.ts", import.meta.url), "utf8");
const ledger = readFileSync(new URL("./SettlementListPage.vue", import.meta.url), "utf8");

describe("settlement creation workbench structure", () => {
  it("lets the operator search a supervisor-approved historical contract by code or name", () => {
    expect(page).toContain('placeholder="搜索合同编号或名称"');
    expect(page).toMatch(/label="有效合同"[\s\S]{0,200}filterable/);
  });

  it("uses the governed five-step order and keeps participant and signature controls outside the wide table", () => {
    expect(state).toMatch(
      /录入结算事实[\s\S]*选择现场复核人[\s\S]*生成冻结结算单[\s\S]*上传乙方签章扫描件[\s\S]*提交审批/
    );
    expect(page).toContain("SettlementApprovalParticipantSelect");
    expect(page).toContain("SettlementCounterpartySignedPdfPanel");
    expect(page.indexOf("jg-table-region--workspace-wide")).toBeLessThan(
      page.indexOf("<SettlementApprovalParticipantSelect")
    );
    expect(page).toContain("workflowNextAction.label");
    expect(page).toContain("workflowNextAction.reason");
    expect(page).toContain(':disabled="!selectedContractVersionId"');
    expect(page).not.toContain(':disabled="!selectedContractVersionId || Boolean(linkedOriginalDocumentId)"');
  });

  it("uses project-scoped participants and TDesign PDF upload with four explicit declarations", () => {
    expect(page).toContain("fetchSettlementParticipantOptions");
    expect(page).not.toContain("fetchOrganizationDirectory");
    expect(participantSelect).toContain("当前项目没有可选现场复核人");
    expect(counterpartyPanel).toContain("<t-upload");
    expect(counterpartyPanel).toContain('accept=".pdf,application/pdf"');
    expect(counterpartyPanel).toContain(':auto-upload="false"');
    expect(counterpartyPanel).toContain("pageOrderMatchesFrozenDocument");
    expect(counterpartyPanel).toContain("counterpartySignedAndDated");
    expect(counterpartyPanel).toContain("everyPageStamped");
    expect(counterpartyPanel).toContain("crossPageSealCompleted");
    expect(counterpartyPanel).not.toContain('type="file"');
  });

  it("keeps the final-settlement declaration structured and restores revision-bound evidence after refresh", () => {
    expect(page).toContain("finalDeclarationAccepted");
    expect(page).toContain("fetchSettlementFinalPreparation");
    expect(page).not.toContain("FINAL_SETTLEMENT_CONFIRMATIONS");
    expect(page).not.toContain("finalCumulativeAmountCents");
    expect(page).toContain("draft.documents?.frozenDocument");
    expect(page).toContain("draft.documents?.counterpartySignedOriginal");
    expect(page).toContain("generateSettlementFrozenDocument");
    expect(page).toContain("linkSettlementCounterpartySignedDocument");
    expect(page).toContain("createPrivateFileDownloadTicket");
    expect(page).not.toContain("window.confirm");
    expect(page).not.toContain("window.prompt");
  });

  it("keeps PDF readability and byte integrity strict while allowing manually reviewed layout differences", () => {
    expect(counterpartyPanel).toContain("不做 OCR 或逐页正文比对");
    expect(counterpartyPanel).toContain("页数、方向或尺寸差异（如有）已确认");
    expect(counterpartyPanel).toContain("PDF 核验快照");
    expect(page).toContain(':linked-declaration="linkedOriginalDeclaration"');
  });

  it("uses audited private preview tickets for desktop comparison and mobile PDF switching", () => {
    expect(page).toContain("SettlementPdfComparisonPanel");
    expect(page).toContain('accessMode: "preview"');
    expect(page).toContain("preparePdfReview");
    expect(counterpartyPanel).toContain("在线核对两份 PDF");
    expect(pdfComparisonPanel).toContain("同步两份文件");
    expect(pdfComparisonPanel).toContain("按冻结结算单重新对齐");
    expect(page).toContain("settlement-pdf-review-v1");
    expect(pdfComparisonPanel).toContain("mobile-document-switch");
  });

  it("mounts a historical page on the old route and opens signed registration from the ledger", () => {
    expect(routes).toContain('path: "结算工作台"');
    expect(routes).toContain('/HistoricalSettlementDraftPage.vue');
    expect(page).toContain("<h1>结算工作台</h1>");
    expect(ledger).toMatch(/id="settlement-ledger-title">\s*结算记录\s*<\/h2>/);
    expect(ledger).toContain("/结算工作台/已签登记");
    expect(ledger).not.toContain("amountYuan");
  });

  it("requires a selected system contract and does not expose a manual contract field", () => {
    expect(page).toContain('v-model="form.projectId"');
    expect(page).toContain('v-model="form.contractOptionValue"');
    expect(page).toContain('placeholder="搜索合同编号或名称"');
    expect(page).toContain("fetchSettlementContractOptions");
    expect(page).not.toContain('v-model="form.contractNo"');
    expect(page).not.toContain('v-model="form.contractName"');
  });

  it("uses a full-width TDesign table, backend preview, paste, batch remark, full-screen anomaly view and sticky totals", () => {
    expect(page).toContain("<t-table");
    expect(page).toContain("previewSettlementLines");
    expect(page).toContain("applyTsvPaste");
    expect(page).toContain("applySelectedRemark");
    expect(page).toContain("<JgFullscreenActionPage");
    expect(page).not.toContain("<t-drawer");
    expect(page).toContain("workbench-footer");
    expect(page).toContain("后端本期合计");
  });

  it("delegates horizontal overflow to each professional table region", () => {
    expect(page).toContain("jg-responsive-workspace");
    expect(page).toContain('data-jg-scroll-owner="child"');
    expect(page).toContain("jg-table-region--workspace-wide");
    expect(page).toContain("jg-table-region--standard");
    expect(page).toContain(':horizontal-scroll-affixed-bottom="true"');
    expect(page).not.toContain(".table-shell :deep(.t-table)");
    expect(page).not.toContain("@media (max-width:");
  });

  it("saves a draft first and submits it without a client-owned total", () => {
    expect(page).toContain("settlementLines: draftPayload.value");
    expect(page).toContain("settlementTemplateVersionId: selectedSettlementTemplateVersionId.value");
    expect(page).toContain("createSettlementDraftRecord");
    expect(page).toContain("updateSettlementDraftRecord");
    expect(page).toContain("submitSettlementDraftRecord");
    expect(page).toContain("提交结算审批");
    expect(page).toContain("useUnsavedChangesGuard");
    expect(page).not.toContain("onBeforeRouteLeave");
    expect(page).not.toContain("amountCents: preview");
    expect(page).not.toContain("form.amountYuan");
    expect(page).toContain("settlement.id");
  });

  it("executes each draft lifecycle action from an authoritative raw capability with fresh CAS", () => {
    expect(page).not.toContain("<BusinessDraftAction");
    expect(page).toContain("shallowRef<DetailActionReadModel[] | null>(null)");
    expect(page).toContain("settlementDraftAvailableActions.value = fresh.availableActions");
    expect(page).toContain("activeDraft.lifecycleBlockers");
    expect(page).toContain("executeSettlementDraftLifecycleAction");
    expect(page).toContain("confirmDeletePristineDraft");
    expect(page).toContain("action: \"delete_pristine_draft\"");
    expect(page).toContain("confirmAbandonApplication");
    expect(page).toContain("action: \"abandon_application\"");
    expect(page).toContain("expectedRevision: settlementDraftLifecycleRevision.value");
    expect(page).toContain("settlementDraftLifecycleContextCurrent");
    expect(page).toContain("routeQueryText(route.query.draftId) === context.draftId");
    expect(page).toContain("settlementWorkbenchComponentAlive");
    expect(page).toContain("invalidateSettlementDraftLifecycleCapability");
    expect(page).toContain("refreshSettlementDraftLifecycleCapability");
    expect(page).toContain(":disabled=\"settlementDraftLifecycleActionBusy\"");
    expect(page).not.toContain("abandonSettlementDraftRecord");
    expect(page).not.toContain("request.action");
    expect(page).not.toContain("enabled: true");
  });

  it("fails closed for zero recommendations, auto-selects one and requires a choice for many", () => {
    expect(page).toContain("SettlementTemplateRecommendationPanel");
    expect(page).toContain("fetchSettlementTemplateRecommendations");
    expect(page).toContain("resolveSettlementTemplateRecommendation");
    expect(page).toContain("blockedSettlementTemplateSelection");
    expect(page).toContain("templateBlockedReason");
    expect(page).toContain("settlementTemplateVersionId");
  });

  it("keeps Excel import behind upload, preview, guarded apply and authenticated downloads", () => {
    expect(page).toContain("<t-upload");
    expect(page).toContain('theme="file-input"');
    expect(page).toContain(':auto-upload="false"');
    expect(page).not.toContain("native-file-input");
    expect(page).toContain("uploadSettlementDraftPrivateFile");
    expect(page).toContain("previewSettlementImport");
    expect(page).toContain("importApplyDisabledReason");
    expect(page).toContain("applyImportedSettlementLines");
    expect(page).toContain("downloadSettlementImportTemplate");
    expect(page).toContain("downloadSettlementImportErrors");
    expect(page).toContain("downloadSettlementImportResult");
    expect(page).not.toContain("{{ importPreview.importId }}");
    expect(page).not.toContain(":href=");
  });

  it("renders backend-blocked historical drafts as preserved read-only input", () => {
    expect(page).toContain("draftSubmissionBlockingReason");
    expect(page).toContain('title="该草稿仅可查看"');
    expect(page).toContain("原草稿明细");
    expect(page).toContain(":data=\"blockedDraftRows\"");
    expect(page).toContain('v-if="!draftSubmissionBlockingReason"');
    expect(page).toContain(
      ':disabled="Boolean(draftSubmissionBlockingReason) || settlementDraftLifecycleActionBusy"'
    );
    expect(page).toContain(
      ':readonly="Boolean(draftSubmissionBlockingReason) || settlementDraftLifecycleActionBusy"'
    );
    expect(page).toContain("if (draftSubmissionBlockingReason.value) return;");
    expect(page).toContain("activeDraft.value?.submissionBlockingReason");
    expect(page).toMatch(
      /activeDraft\.value = draft;[\s\S]*if \(draftSubmissionBlockingReason\.value\) \{[\s\S]*return true;[\s\S]*await loadSourceLines\(\);/
    );
    expect(page).toMatch(
      /async function loadSourceLines\(\) \{[\s\S]*if \(draftSubmissionBlockingReason\.value\) return;/
    );
    expect(page).not.toMatch(/contractTypeKey\s*===/);
  });
});
