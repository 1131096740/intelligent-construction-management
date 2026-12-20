import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatFundRegistrationKindLabel } from "./fund-account-ledger.helpers";

const fundsDir = path.resolve(import.meta.dirname);

describe("Project Cash Return UI structure", () => {
  it("mounts FundProjectCashReturns toolbar + sub-tab and renders cash_return history labels in FundAccountsPage", () => {
    const source = readFileSync(path.join(fundsDir, "FundAccountsPage.vue"), "utf8");
    expect(source).toContain("FundProjectCashReturns");
    expect(source).toContain('"cash-returns"');
    expect(source).toContain("activeView === 'cash-returns'");
    expect(source).toContain("项目现金回流");
    expect(source).toContain("formatFundRegistrationKindLabel");
    expect(formatFundRegistrationKindLabel("cash_return_receipt")).toBe("项目现金回流登记");
    expect(formatFundRegistrationKindLabel("cash_return_reversal")).toBe("项目现金回流冲销");
  });

  it("exposes three-ledger preview, partial-return linkage, optional voucher upload, and guarded reversal across full-screen cash return pages", () => {
    const listSource = readFileSync(path.join(fundsDir, "FundProjectCashReturns.vue"), "utf8");
    const formSource = readFileSync(path.join(fundsDir, "FundCashReturnFormPage.vue"), "utf8");
    const detailSource = readFileSync(path.join(fundsDir, "FundCashReturnDetailPage.vue"), "utf8");

    expect(listSource).toContain("登记项目现金回流");
    expect(listSource).toContain("downloadPrivateFileByTicket");
    expect(listSource).toContain("useCompactViewport");
    expect(listSource).toContain("<JgLedgerTable");
    expect(listSource).toContain("useTablePreferences");
    expect(listSource).toContain("JgLedgerSummaryCell");
    expect(listSource).toContain("<JgBusinessRecordLink");
    expect(listSource).not.toContain("rowHeight: 60");
    expect(listSource).not.toContain("type: 'virtual'");
    expect(listSource).not.toContain("挂靠");

    expect(formSource).toContain("JgActionPageShell");
    expect(formSource).toContain("回流对应金额（元）");
    expect(formSource).toContain("实收现金金额（元）");
    expect(formSource).toContain("手续费（元，可填 0）");
    expect(formSource).toContain("同步冲减对应原成本");
    expect(formSource).toContain("实际到账核对文字依据（必填）");
    expect(formSource).toContain("凭证附件（可选，图片或 PDF）");
    expect(formSource).toContain("unsettledHistoricalAdvanceWarning");
    expect(formSource).not.toContain("挂靠");

    expect(detailSource).toContain("JgActionPageShell");
    expect(detailSource).toContain("冲销作废项目现金回流");
    expect(detailSource).toContain("downloadPrivateFileByTicket");
    expect(detailSource).not.toContain("挂靠");
  });
});
