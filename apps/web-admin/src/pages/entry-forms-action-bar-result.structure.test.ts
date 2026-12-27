import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ENTRY_FORM_PAGES = [
  "./business-parties/BusinessPartyCreatePage.vue",
  "./contracts/ContractLegacyDebtOffsetFormPage.vue",
  "./contracts/ExternalContractCreatePage.vue",
  "./funds/BankFeeFormPage.vue",
  "./funds/CompanyPoolReceiptFormPage.vue",
  "./funds/FundAdvanceFormPage.vue",
  "./funds/FundCashReturnFormPage.vue",
  "./funds/NonOperatingIncomeFormPage.vue",
  "./funds/OfflinePaidBackfillCreatePage.vue",
  "./funds/PrincipalRepaymentBackfillFormPage.vue",
  "./loan-ledger/LoanBilateralOffsetFormPage.vue",
  "./loan-ledger/OutboundLoanBackfillFormPage.vue",
  "./loan-ledger/OutboundLoanFormPage.vue",
  "./loan-ledger/OutboundLoanRepaymentFormPage.vue",
  "./payment-plans/PaymentPlanFormPage.vue"
] as const;

const readPage = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("Wave 5B: 15 个新建/填报表单页统一接入 JgFormActionBar 与 JgSubmitResult 结构守卫", () => {
  it("全部 15 个填报表单页接入吸底主操作栏 <JgFormActionBar> 与提交成功回执 <JgSubmitResult>", () => {
    for (const file of ENTRY_FORM_PAGES) {
      const source = readPage(file);
      expect(source, `${file} must import JgFormActionBar`).toContain(
        "JgFormActionBar.vue"
      );
      expect(source, `${file} must render <JgFormActionBar`).toContain(
        "<JgFormActionBar"
      );
      expect(source, `${file} must import JgSubmitResult`).toContain(
        "JgSubmitResult.vue"
      );
      expect(source, `${file} must render <JgSubmitResult`).toContain(
        "<JgSubmitResult"
      );
      expect(source, `${file} must bind submittedResult`).toContain(
        "submittedResult"
      );
      expect(source, `${file} must wire primary detail link`).toContain(
        ":primary-action-to="
      );
      expect(source, `${file} must wire create-another handler`).toContain(
        "@create-another="
      );
      expect(source, `${file} must wire secondary ledger navigation`).toMatch(
        /:?secondary-action-to=/u
      );
    }
  });

  it("15 个填报表单页清零裸 <t-tag> 与非危险 theme=\"warning\" 按钮，并保留 Wave 4A/4D 关键防错守卫", () => {
    for (const file of ENTRY_FORM_PAGES) {
      const source = readPage(file);
      expect(source, `${file} must not render bare <t-tag>`).not.toMatch(
        /<t-tag\b/u
      );
      expect(
        source,
        `${file} must not render theme="warning" t-button`
      ).not.toMatch(/<t-button\b[^>]*theme="warning"/u);
    }

    const poolReceipt = readPage("./funds/CompanyPoolReceiptFormPage.vue");
    expect(poolReceipt).toContain("allowPostOpeningOnResubmit");

    const offlineBackfill = readPage("./funds/OfflinePaidBackfillCreatePage.vue");
    expect(offlineBackfill).toContain("isAfterOpeningDate");
    expect(offlineBackfill).toContain("includedInOpeningDisabled");

    const loanBackfill = readPage("./loan-ledger/OutboundLoanBackfillFormPage.vue");
    expect(loanBackfill).toContain("initRequestSeq");
  });
});
