import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import { createUnsavedChangesGuard } from "./unsaved-changes-guard";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const GUARDED_FORM_PAGES = [
  "pages/contracts/ContractWorkbenchPage.vue",
  "pages/contracts/ExternalContractCreatePage.vue",
  "pages/contracts/ContractTakeoverPage.vue",
  "pages/settlements/SignedContractSettlementPage.vue",
  "pages/funds/OfflinePaidBackfillCreatePage.vue",
  "pages/payments/PaymentWorkbenchPage.vue",
  "pages/business-parties/BusinessPartyCreatePage.vue",
  "pages/business-parties/BusinessPartyEditorPage.vue",
  "pages/company-entities/CompanyEntityListPage.vue",
  "pages/fund-movements/CompanyTransferPage.vue",
  "pages/fund-executions/FundExecutionWorkbenchPage.vue",
  "pages/temporary-contract-advances/TemporaryContractAdvanceListPage.vue",
  "pages/general-procurement/GeneralProcurementWorkbenchPage.vue",
  "pages/projects/ProjectOperatingOverviewPage.vue",
  "pages/projects/ProjectOperatingTakeoverPage.vue",
  "pages/projects/HistoryExpensePage.vue",
  "pages/delegations/DelegationListPage.vue",
  "pages/contract-templates/LayoutTemplateEditorPage.vue",
  "pages/settlement-templates/SettlementTemplateEditorPage.vue",
  "pages/funds/FundAdvanceFormPage.vue",
  "pages/funds/FundCashReturnFormPage.vue",
  "pages/funds/NonOperatingIncomeFormPage.vue",
  "pages/funds/FundAccountsPage.vue",
  "pages/contracts/SignedContractChanges.vue",
  "pages/contracts/workbench/ContractWordEditor.vue",
  "pages/payments/PaymentFinanceEntryForm.vue",
  "pages/contract-templates/ContractRichTemplateStudioPanel.vue",
  "pages/settings/SettingsPage.vue",
  "pages/organization/components/OrganizationDetailsDrawer.vue",
  "pages/organization/components/PersonnelDetailsDrawer.vue",
  "pages/spot-procurement/components/DirectSpotPaymentDialog.vue",
  "pages/general-procurement/components/GeneralProcurementPaymentDialog.vue",
  "pages/projects/components/AffiliateCompanyContractPanel.vue",
  "pages/projects/components/OwnerContractPanel.vue",
  "components/BusinessEntryForm.vue"
];

describe("unsaved-changes-guard enhancements and 13+ form coverage (#675 M3)", () => {
  it("suppresses leave and beforeunload prompts cleanly after markSubmitted and resumes after resetSubmitted", async () => {
    const dirty = ref(true);
    const confirmLeave = vi.fn(async () => false);
    const guard = createUnsavedChangesGuard({ isDirty: dirty, confirmLeave });

    await expect(guard.requestLeave()).resolves.toBe(false);
    expect(confirmLeave).toHaveBeenCalledTimes(1);

    guard.markSubmitted();
    await expect(guard.requestLeave()).resolves.toBe(true);
    expect(confirmLeave).toHaveBeenCalledTimes(1);

    const unloadAfterSubmit = { preventDefault: vi.fn(), returnValue: undefined } as unknown as BeforeUnloadEvent;
    guard.beforeUnload(unloadAfterSubmit);
    expect(unloadAfterSubmit.preventDefault).not.toHaveBeenCalled();

    guard.resetSubmitted();
    await expect(guard.requestLeave()).resolves.toBe(false);
    expect(confirmLeave).toHaveBeenCalledTimes(2);
  });

  it("allows exactly one navigation without prompting when allowNextNavigation is invoked", async () => {
    const confirmLeave = vi.fn(async () => false);
    const guard = createUnsavedChangesGuard({ isDirty: () => true, confirmLeave });

    guard.allowNextNavigation();
    await expect(guard.requestLeave()).resolves.toBe(true);
    expect(confirmLeave).not.toHaveBeenCalled();

    await expect(guard.requestLeave()).resolves.toBe(false);
    expect(confirmLeave).toHaveBeenCalledTimes(1);
  });

  it("wires useUnsavedChangesGuard or useServerFormDraft across at least 13 major create/edit form pages", () => {
    expect(GUARDED_FORM_PAGES.length).toBeGreaterThanOrEqual(13);
    for (const relativePath of GUARDED_FORM_PAGES) {
      const source = fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
      const hasGuard =
        source.includes("useUnsavedChangesGuard") || source.includes("useServerFormDraft");
      expect(
        hasGuard,
        `${relativePath} should use useUnsavedChangesGuard or useServerFormDraft`
      ).toBe(true);
    }
  });

  it("clears ContractWorkbench dirty state synchronously before draft save router.replace and approval submit router.push", () => {
    const workbenchComposable = fs.readFileSync(
      path.join(srcRoot, "pages/contracts/workbench/use-simple-contract-workbench.ts"),
      "utf8"
    );
    const workbenchPage = fs.readFileSync(
      path.join(srcRoot, "pages/contracts/ContractWorkbenchPage.vue"),
      "utf8"
    );
    expect(workbenchPage).toContain("isDirty: hasUnsavedChanges");
    expect(workbenchComposable).toContain("const hasUnsavedChanges = computed(");
    const applyIdx = workbenchComposable.indexOf("applySnapshot(next);");
    const replaceIdx = workbenchComposable.indexOf("await router.replace(`/合同工作台/");
    expect(applyIdx).toBeGreaterThan(-1);
    expect(replaceIdx).toBeGreaterThan(applyIdx);

    const submittedIdx = workbenchComposable.indexOf("submitted.value = true;");
    const pushIdx = workbenchComposable.indexOf("if (details.value) await router.push(details.value);");
    expect(submittedIdx).toBeGreaterThan(-1);
    expect(pushIdx).toBeGreaterThan(submittedIdx);
  });
});
