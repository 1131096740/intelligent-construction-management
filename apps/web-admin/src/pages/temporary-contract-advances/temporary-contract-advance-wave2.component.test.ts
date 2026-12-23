import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const detailPage = readFileSync(
  resolve(__dirname, "./TemporaryContractAdvanceDetailPage.vue"),
  "utf8"
);
const apiFile = readFileSync(
  resolve(__dirname, "../../api/temporary-contract-advance.api.ts"),
  "utf8"
);

describe("Wave 2: TemporaryContractAdvance & ExpenseConversion draft edit and withdrawal UI", () => {
  it("API exposes full-field draft save and expense conversion withdraw/edit/resubmit/abandon endpoints", () => {
    expect(apiFile).toContain("export function saveTemporaryContractAdvanceDraft");
    expect(apiFile).toContain("/draft");
    expect(apiFile).toContain("export function withdrawTemporaryContractAdvanceExpenseConversion");
    expect(apiFile).toContain("/withdrawal");
    expect(apiFile).toContain("export function updateTemporaryContractAdvanceExpenseConversionDraft");
    expect(apiFile).toContain("export function resubmitTemporaryContractAdvanceExpenseConversion");
    expect(apiFile).toContain("/resubmission");
    expect(apiFile).toContain("export function abandonTemporaryContractAdvanceExpenseConversion");
    expect(apiFile).toContain("/abandonment");
  });

  it("unlocks project, payer company, payee party/bank fields with project switch confirmation dialog and save-draft button", () => {
    expect(detailPage).toContain("reviseProjectId");
    expect(detailPage).toContain("revisePayerCompanyId");
    expect(detailPage).toContain("revisePayeePartyId");
    expect(detailPage).toContain("revisePayeeName");
    expect(detailPage).toContain("revisePayeeCreditCode");
    expect(detailPage).toContain("revisePayeeBankName");
    expect(detailPage).toContain("revisePayeeBankAccount");
    expect(detailPage).toContain("projectSwitchDialogVisible");
    expect(detailPage).toContain("确认切换所属项目");
    expect(detailPage).toContain("saveDraftRevision");
    expect(detailPage).toContain("保存草稿");
  });

  it("uses TDesign dialog with optional reason and no password for main & expense conversion withdrawals, plus draft edit/abandon dialogs", () => {
    expect(detailPage).toContain('header="撤回待补合同暂付款审批"');
    expect(detailPage).toContain('header="撤回转无合同费用审批"');
    expect(detailPage).toContain('header="编辑转无合同费用草稿"');
    expect(detailPage).toContain('header="放弃转无合同费用草稿"');
    expect(detailPage).toContain("撤回原因（选填）");
    expect(detailPage).toContain("confirmExpenseWithdraw");
    expect(detailPage).toContain("submitExpenseDraftEdit");
    expect(detailPage).toContain("confirmExpenseAbandon");
  });
});
