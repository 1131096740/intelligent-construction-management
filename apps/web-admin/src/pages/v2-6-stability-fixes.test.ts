import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hasNavigationEntryAccess } from "@jiangkong/shared-domain";

const readSrc = (relativePath: string) =>
  readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");

describe("v2.6 stability hotfix regression guards (P0 + P1)", () => {
  it("keeps spot procurement photo/quotation uploads outside <details> with clear project hint and stable clientRowKey", () => {
    const spotWorkbench = readSrc("pages/spot-procurement/SpotProcurementWorkbenchPage.vue");
    expect(spotWorkbench).toContain("clientRowKey: crypto.randomUUID()");
    expect(spotWorkbench).toContain("请先在上方选择项目，再上传现场参考照片。");
    expect(spotWorkbench.indexOf('ref="photoPicker"')).toBeLessThan(
      spotWorkbench.indexOf('class="create-optional-section"')
    );
    expect(spotWorkbench.indexOf('ref="quotationPicker"')).toBeLessThan(
      spotWorkbench.indexOf('class="create-optional-section"')
    );

    const spotDetail = readSrc("pages/spot-procurement/SpotProcurementDetailPage.vue");
    expect(spotDetail).toContain("clientRowKey: line.id || crypto.randomUUID()");

    const lineEditor = readSrc("pages/spot-procurement/components/ProcurementLineEditor.vue");
    expect(lineEditor).toContain("resolveMobileRowKey(line, index)");
    expect(lineEditor).toContain("data-mobile-line-index");
    expect(lineEditor).toContain("data-mobile-field");
  });

  it("buffers intermediate decimal inputs in NotionBillTable mobile cards so decimal points are never eaten", () => {
    const billTable = readSrc("pages/contracts/workbench/NotionBillTable.vue");
    expect(billTable).toContain("mobileTextDrafts");
    expect(billTable).toContain("isIntermediateDecimalInput");
    expect(billTable).toContain("onMobileTextInput");
    expect(billTable).toContain("commitMobileTextCell");
  });

  it("fixes SettlementDetailPage recovery UUID binding, mobile contract PDF button visibility, and takeover sticky header", () => {
    const settlementDetail = readSrc("pages/settlements/SettlementDetailPage.vue");
    expect(settlementDetail).toContain(':settlement-id="settlementDetail.settlementId || settlementDetail.id"');

    const contractDetail = readSrc("pages/contracts/ContractDetailPage.vue");
    expect(contractDetail).toContain(
      ".contract-detail-page--has-mobile-approval :deep(.jg-detail-header__actions > .t-button--variant-base.t-button--theme-primary)"
    );

    const takeover = readSrc("pages/contracts/ContractTakeoverPage.vue");
    expect(takeover).toContain(".takeover-header--sticky { position: static; }");
  });

  it("persists PaymentWorkbenchPage invoice slot summary, fixes PaymentDetailPage approver overview tab, and filters empty Clearing project option", () => {
    const paymentWorkbench = readSrc("pages/payments/PaymentWorkbenchPage.vue");
    expect(paymentWorkbench).toContain("formatInvoiceSlotSummary(invoiceSlotDraft.value)");
    expect(paymentWorkbench).toContain("invoiceSlotDraft: { ...invoiceSlotDraft.value }");
    expect(paymentWorkbench).toContain("invoiceSlotDraft.value = createEmptyInvoiceSlotDraft()");

    const paymentDetail = readSrc("pages/payments/PaymentDetailPage.vue");
    expect(paymentDetail).toContain(`<template v-if="activeTab === 'overview'">`);
    expect(paymentDetail).not.toContain(`v-if="!paymentReviewEnabled && activeTab === 'overview'"`);

    const clearing = readSrc("pages/clearing/ClearingWorkbenchPage.vue");
    expect(clearing).toContain("projectOptions.value.filter((option) => Boolean(option.value))");
  });

  it("fixes ApprovalProgressPanel remindChannel=in_app detection + popconfirm disabled, focus-trap overlay delegation, and org password drawer overlay close", () => {
    const approvalPanel = readSrc("components/ApprovalProgressPanel.vue");
    expect(approvalPanel).toContain('if (flow.remindChannel === "in_app") return "in_app"');
    expect(approvalPanel).toContain("const operationAllowed = capability.canRemind;");
    expect(approvalPanel).toContain(':disabled="!canTriggerReminder(flow) || !eligibleRecipients(flow).length || sending"');

    const focusTrap = readSrc("lib/use-focus-trap.ts");
    expect(focusTrap).toContain("isHandledByHigherOverlay");

    const orgDrawer = readSrc("pages/organization/components/OrganizationUserCreationDrawer.vue");
    expect(orgDrawer).toContain(':close-on-overlay-click="false"');

    const durablePicker = readSrc("components/DurableFilePicker.vue");
    expect(durablePicker).toContain("markImageBlobProcessed(rawFile)");
  });

  it("exposes contract_legacy_debt_offset navigation entry to contract and comprehensive staff roles", () => {
    expect(hasNavigationEntryAccess("contract_legacy_debt_offset", ["contract_staff"])).toBe(true);
    expect(hasNavigationEntryAccess("contract_legacy_debt_offset", ["contract_director"])).toBe(true);
    expect(hasNavigationEntryAccess("contract_legacy_debt_offset", ["comprehensive_staff"])).toBe(true);
    expect(hasNavigationEntryAccess("contract_legacy_debt_offset", ["employee"])).toBe(false);
  });

  it("displays uploaded photos and attachments inline on default approval screens for spot procurement, payment, settlement, and contract", () => {
    const spotDetail = readSrc("pages/spot-procurement/SpotProcurementDetailPage.vue");
    expect(spotDetail).toContain('aria-label="申请附件与现场照片"');
    expect(spotDetail).toContain('<EvidenceFileCards :files="detail.attachments" />');

    const paymentDetail = readSrc("pages/payments/PaymentDetailPage.vue");
    expect(paymentDetail).toContain('aria-label="付款依据与凭证附件"');
    expect(paymentDetail).toContain("<EvidenceFileCards");

    const settlementDetail = readSrc("pages/settlements/SettlementDetailPage.vue");
    expect(settlementDetail).toContain('aria-label="结算附件与凭证资料"');
    expect(settlementDetail).toContain("<JgAttachmentPanel");

    const contractDetail = readSrc("pages/contracts/ContractDetailPage.vue");
    expect(contractDetail).toContain("fileId: file.fileId");
    expect(contractDetail).toContain(':inline-gallery-items="contractInlineGalleryItems"');
    expect(contractDetail).toContain('aria-label="审批核对合同文件与附件"');

    const contractOverview = readSrc("pages/contracts/components/ContractDetailOverviewSection.vue");
    expect(contractOverview).toContain("<JgInlineFileGallery");
    expect(contractOverview).toContain(':items="inlineGalleryItems"');
  });

  it("renders material/expense line tables with totals and line-sum header amounts on approval overview screens", () => {
    const spotDetail = readSrc("pages/spot-procurement/SpotProcurementDetailPage.vue");
    expect(spotDetail).toContain('aria-label="采购材料明细表"');
    expect(spotDetail).toContain("spotLinesEstimatedSummary");
    expect(spotDetail).toContain("spotHeaderAmountDisplay");
    expect(spotDetail).not.toContain("SpotProcurementSubmissionHistory");

    const generalDetail = readSrc("pages/general-procurement/GeneralProcurementDetailPage.vue");
    expect(generalDetail).toContain("generalHeaderAmountDisplay");

    const generalGrid = readSrc("pages/general-procurement/components/GeneralProcurementRequestGrid.vue");
    expect(generalGrid).toContain("readonlyTableColumns");
    expect(generalGrid).toContain("linesEstimatedSummary");

    const expenseLines = readSrc("pages/expense-claims/components/ExpenseClaimLinesCards.vue");
    expect(expenseLines).toContain("linesTotalDisplay");

    const settlementDetail = readSrc("pages/settlements/SettlementDetailPage.vue");
    expect(settlementDetail).toContain('aria-label="结算明细概览"');
    expect(settlementDetail).not.toContain("查看提交时原始填单留痕");
  });
});
