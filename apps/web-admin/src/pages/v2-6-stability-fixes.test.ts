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
});
