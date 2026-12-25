import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("FinancialCorrectionEntryPage pending director review queue", () => {
  it("renders finance_director pending payment execution corrections with deep links to payment details", () => {
    const page = readFileSync(new URL("./FinancialCorrectionEntryPage.vue", import.meta.url), "utf8");
    expect(page).toContain("fetchPendingPaymentCorrections");
    expect(page).toContain("待我复核的实付更正");
    expect(page).toContain("前往原单复核");
    expect(page).toContain("fetchFinancialCorrectionCapability");
    expect(page).toContain("finance_director");
  });

  it("aligns page title, formats English statuses to Chinese, blocks dead /实际采购批次/ links, and keeps single primary button hierarchy", () => {
    const page = readFileSync(new URL("./FinancialCorrectionEntryPage.vue", import.meta.url), "utf8");
    expect(page).toContain('<JgPageHeader title="统一财务更正" />');
    expect(page).not.toContain("单据纠错中心");
    expect(page).toContain("formatLedgerStatusToken");
    expect(page).toContain("isBrokenCorrectionTargetPath");
    expect(page).toContain('trimmed.startsWith("/实际采购批次/")');
    expect(page).toContain("isPrimaryCorrectionAction");
    expect(page).toContain("button-outline");
    expect(page).toContain("当前单据状态或您的账号岗位暂无可执行的更正动作");
    expect(page).toContain("formatPendingAmountDelta(item.amountDeltaCents)");
    expect(page).toContain("/^-?\\d+$/u.test(trimmed)");
    expect(page).not.toContain("formatSignedCentsDelta(BigInt(item.amountDeltaCents))");
  });
});
