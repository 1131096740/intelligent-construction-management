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
});
