import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const fundsDir = path.resolve(import.meta.dirname);

describe("Batch 2 Project Cash Return UI structure", () => {
  it("mounts FundProjectCashReturns toolbar + tab and renders cash_return history labels in FundAccountsPage", () => {
    const source = readFileSync(path.join(fundsDir, "FundAccountsPage.vue"), "utf8");
    expect(source).toContain("FundProjectCashReturns");
    expect(source).toContain('value="cash-returns"');
    expect(source).toContain('label="项目现金回流"');
    expect(source).toContain("cash_return_receipt: '项目现金回流登记'");
    expect(source).toContain("cash_return_reversal: '项目现金回流冲销'");
  });

  it("exposes three-ledger preview, partial-return linkage, optional voucher upload, and guarded reversal in FundProjectCashReturns", () => {
    const source = readFileSync(path.join(fundsDir, "FundProjectCashReturns.vue"), "utf8");
    expect(source).toContain("项目现金回流登记");
    expect(source).toContain("回流对应金额（元）");
    expect(source).toContain("实收现金金额（元）");
    expect(source).toContain("手续费（元，可填 0）");
    expect(source).toContain("同步冲减对应原成本");
    expect(source).toContain("实际到账核对文字依据（必填）");
    expect(source).toContain("凭证附件（可选，图片或 PDF）");
    expect(source).toContain("确认冲销项目现金回流");
    expect(source).toContain("downloadPrivateFileByTicket");
    expect(source).not.toContain("挂靠");
  });
});
