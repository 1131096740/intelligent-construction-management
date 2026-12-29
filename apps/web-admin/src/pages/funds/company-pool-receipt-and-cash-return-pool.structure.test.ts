import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
}

describe("Channel 2 (CompanyPoolReceipt) & Channel 3 (Multi-project Cash Return Pool) UI structure", () => {
  it("CompanyPoolReceiptFormPage enforces three-state opening guard, receipt categories, and password confirmation for direct confirm", () => {
    const code = readSrc("pages/funds/CompanyPoolReceiptFormPage.vue");
    expect(code).toContain("JgActionPageShell");
    expect(code).toContain("useFundAccountOpeningTreatment");
    expect(code).toContain("post_opening_add");
    expect(code).toContain("included_in_opening");
    expect(code).toContain("legacy_project_collection");
    expect(code).toContain("requiresPasswordNow");
    expect(code).toContain("JgFileUploader");
    expect(code).not.toContain("DurableFilePicker");
    expect(code).toContain("绝不产生外部借款待还本金");
  });

  it("CompanyPoolReceiptDetailPage supports confirm, return, resubmit, cancel, and password-confirmed reversal", () => {
    const code = readSrc("pages/funds/CompanyPoolReceiptDetailPage.vue");
    expect(code).toContain("confirmCompanyPoolReceipt");
    expect(code).toContain("returnCompanyPoolReceipt");
    expect(code).toContain("cancelCompanyPoolReceipt");
    expect(code).toContain("reverseCompanyPoolReceipt");
    expect(code).toContain("confirmationPassword");
  });

  it("FundAccountsPage exposes CompanyPoolReceipts tab, create button, and aggregates pending pool receipts & legacy debt offsets", () => {
    const code = readSrc("pages/funds/FundAccountsPage.vue");
    expect(code).toContain("company-pool-receipts");
    expect(code).toContain("CompanyPoolReceiptsPanel");
    expect(code).toContain("fetchCompanyPoolReceipts");
    expect(code).toContain("fetchContractLegacyDebtOffsets");
    expect(code).toContain("/资金账户/统筹资金入账/新建");
  });

  it("FundCashReturnFormPage offers attributionScope toggle (project vs company_pool) hiding project/contract/cost-offset fields in company_pool mode", () => {
    const code = readSrc("pages/funds/FundCashReturnFormPage.vue");
    expect(code).toContain("form.attributionScope");
    expect(code).toContain("company_pool");
    expect(code).toContain("多项目混池（公司统筹，不绑单一项目）");
    expect(code).toContain("公司日常资金费用");
    expect(code).toContain('form.attributionScope !== "company_pool"');
  });

  it("FundCashReturnDetailPage & FundProjectCashReturns label company_pool returns cleanly without requiring a single project", () => {
    const detailCode = readSrc("pages/funds/FundCashReturnDetailPage.vue");
    const listCode = readSrc("pages/funds/FundProjectCashReturns.vue");
    expect(detailCode).toContain("多项目混池（公司统筹）");
    expect(detailCode).toContain("attributionScopeLabel");
    expect(listCode).toContain("多项目混池（公司统筹）");
  });

  it("registers all Channel 2 routes in route-records.ts", () => {
    const routes = readSrc("routes/route-records.ts");
    expect(routes).toContain("资金账户/统筹资金入账/新建");
    expect(routes).toContain("资金账户/统筹资金入账/:id");
    expect(routes).toContain("资金账户/统筹资金入账/:id/修改");
  });
});
