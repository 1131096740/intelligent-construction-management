import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LEDGER_STICKY_HEADER_AFFIX,
  VIRTUAL_SCROLL_THRESHOLD,
  formatCentsBigIntYuan,
  parseCentsString,
  parseDisplayAmountToCents,
  resolveStickyHeaderAffix,
  sumCentsValues,
  sumDisplayAmounts
} from "./ledger-totals";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("ledger sticky headers and exact BigInt totals (#675 M3)", () => {
  it("coordinates sticky header affix cleanly with #662 virtual scroll threshold", () => {
    expect(resolveStickyHeaderAffix(20, false)).toEqual(LEDGER_STICKY_HEADER_AFFIX);
    expect(resolveStickyHeaderAffix(59, true)).toEqual(LEDGER_STICKY_HEADER_AFFIX);
    expect(resolveStickyHeaderAffix(VIRTUAL_SCROLL_THRESHOLD, true)).toBe(false);
    expect(resolveStickyHeaderAffix(120, true)).toBe(false);
  });

  it("parses and sums large financial amounts in integer cents with zero floating-point drift", () => {
    expect(parseCentsString("12345678901234")).toBe(12345678901234n);
    expect(parseCentsString("not-a-number")).toBeNull();

    expect(parseDisplayAmountToCents("¥12,345.67")).toBe(1234567n);
    expect(parseDisplayAmountToCents("1000.5 元")).toBe(100050n);
    expect(parseDisplayAmountToCents("-¥50.25")).toBe(-5025n);
    expect(parseDisplayAmountToCents("待确定")).toBeNull();
    expect(parseDisplayAmountToCents("—")).toBeNull();

    const summedCents = sumCentsValues(["10", "20", "30", null, "invalid"]);
    expect(summedCents).toEqual({ totalCents: 60n, count: 3 });

    const summedDisplay = sumDisplayAmounts(["¥0.10", "¥0.20", "无固定总价"]);
    expect(summedDisplay).toEqual({ totalCents: 30n, count: 2 });
    expect(formatCentsBigIntYuan(summedDisplay.totalCents)).toBe("¥0.30");
    expect(formatCentsBigIntYuan(-123456n)).toBe("-¥1,234.56");
  });

  it("enables unified viewport scroll and financial summary totals across core ledgers without breaking virtual scroll", () => {
    const bucket1Ledgers = [
      "pages/contracts/ContractListPage.vue",
      "pages/settlements/SettlementListPage.vue",
      "pages/payments/PaymentListPage.vue",
      "pages/expense-claims/ExpenseClaimWorkbenchPage.vue",
      "pages/spot-procurement/SpotProcurementWorkbenchPage.vue",
      "pages/general-procurement/GeneralProcurementWorkbenchPage.vue"
    ];
    for (const ledgerPath of bucket1Ledgers) {
      const source = fs.readFileSync(path.join(srcRoot, ledgerPath), "utf8");
      expect(source, `${ledgerPath} should enable scroll-mode="viewport"`).toContain('scroll-mode="viewport"');
      expect(source, `${ledgerPath} should not use legacy :header-affixed-top`).not.toContain(":header-affixed-top=");
      expect(source, `${ledgerPath} should bind :foot-data`).toContain(":foot-data=");
    }

    const fundFlow = fs.readFileSync(path.join(srcRoot, "pages/fund-flow/FundFlowPage.vue"), "utf8");
    expect(fundFlow).toContain(":foot-data=");
    expect(fundFlow).toContain("threshold: 60");
    expect(fundFlow).toMatch(/scroll-mode="viewport"|resolveStickyHeaderAffix\(displayRows\.length, true\)/);
    expect(fundFlow).toContain("jg-money--inflow");
    expect(fundFlow).toContain("jg-money--outflow");
    expect(fundFlow).toContain("flow-summary-inline");
    expect(fundFlow).toContain("fundFlowPageFootData");
  });
});
