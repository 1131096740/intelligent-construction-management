import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LEDGER_STICKY_HEADER_AFFIX,
  LEDGER_STICKY_HEADER_AFFIX_MOBILE,
  LEDGER_VIEWPORT_MAX_HEIGHT,
  VIRTUAL_SCROLL_THRESHOLD,
  formatCentsBigIntYuan,
  formatTenThousandthsBigIntYuan,
  parseCentsString,
  parseDisplayAmountToCents,
  parseDisplayAmountToTenThousandths,
  resolveStickyHeaderAffix,
  sumCentsValues,
  sumDisplayAmounts,
  sumDisplayAmountsScaled
} from "./ledger-totals";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("ledger sticky headers and exact BigInt totals (#675 M3)", () => {
  it("coordinates sticky header affix cleanly with #662 virtual scroll threshold", () => {
    expect(LEDGER_VIEWPORT_MAX_HEIGHT).toContain("var(--jg-visible-height, 100dvh)");
    expect(LEDGER_VIEWPORT_MAX_HEIGHT).not.toContain("100vh");
    expect(LEDGER_STICKY_HEADER_AFFIX_MOBILE).toEqual({ offsetTop: 56, zIndex: 8 });
    expect(resolveStickyHeaderAffix(20, false)).toEqual(LEDGER_STICKY_HEADER_AFFIX);
    expect(resolveStickyHeaderAffix(59, true)).toEqual(LEDGER_STICKY_HEADER_AFFIX);
    expect(resolveStickyHeaderAffix(20, false, true)).toBe(false);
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

  it("parses and sums 3-4 decimal yuan amounts exactly with BigInt instead of silently dropping them", () => {
    expect(parseDisplayAmountToTenThousandths("¥12,345.6789")).toBe(123456789n);
    expect(parseDisplayAmountToTenThousandths("¥12，345.67")).toBe(123456700n);
    expect(parseDisplayAmountToTenThousandths("12,345.67 元")).toBe(123456700n);
    expect(parseDisplayAmountToTenThousandths("100.5")).toBe(1005000n);
    expect(parseDisplayAmountToTenThousandths("25.125 元")).toBe(251250n);
    expect(parseDisplayAmountToTenThousandths("-¥0.0001")).toBe(-1n);
    // 兼容 <JgAmount> 输出的规范数学减号 U+2212 与展示容错前缀 ≈/~
    expect(parseDisplayAmountToTenThousandths("\u2212¥12,500.00")).toBe(-125000000n);
    expect(parseDisplayAmountToTenThousandths("≈¥1,234.57")).toBe(12345700n);
    expect(parseDisplayAmountToTenThousandths("≈\u2212¥1,234.57")).toBe(-12345700n);
    expect(parseDisplayAmountToTenThousandths("~ ¥500.25")).toBe(5002500n);
    // 严守前导单次币符剥离，拒绝畸形多币符与非金额占位文本
    expect(parseDisplayAmountToTenThousandths("¥100¥200")).toBeNull();
    expect(parseDisplayAmountToTenThousandths("100¥200")).toBeNull();
    expect(parseDisplayAmountToTenThousandths("—")).toBeNull();
    expect(parseDisplayAmountToTenThousandths("10.12345")).toBeNull();
    expect(parseDisplayAmountToTenThousandths("无固定总价")).toBeNull();

    // Cent-only parser rejects non-zero 3rd/4th decimals instead of rounding silently,
    // while accepting trailing-zero equivalents.
    expect(parseDisplayAmountToCents("¥123.4500")).toBe(12345n);
    expect(parseDisplayAmountToCents("¥123.4567")).toBeNull();

    const scaled = sumDisplayAmountsScaled([
      "¥100.1234",
      "¥200.5678",
      "¥0.3089",
      "¥90071992547409.9999",
      "无固定总价",
      "—"
    ]);
    expect(scaled).toEqual({
      totalTenThousandths: 900719925477110000n,
      count: 4
    });
    expect(formatTenThousandthsBigIntYuan(scaled.totalTenThousandths)).toBe("¥90,071,992,547,711.00");

    const withFractional = sumDisplayAmountsScaled(["¥100.123", "¥200.0004"]);
    expect(formatTenThousandthsBigIntYuan(withFractional.totalTenThousandths)).toBe("¥300.1234");

    const negative = sumDisplayAmountsScaled(["-¥50.2501", "¥10.0000"]);
    expect(formatTenThousandthsBigIntYuan(negative.totalTenThousandths)).toBe("-¥40.2501");

    expect(formatTenThousandthsBigIntYuan(0n)).toBe("¥0.00");
  });

  it("enables unified viewport scroll and financial summary totals across core ledgers without breaking virtual scroll", () => {
    const coreLedgers = [
      "pages/contracts/ContractListPage.vue",
      "pages/settlements/SettlementListPage.vue",
      "pages/payments/PaymentWorkbenchListPage.vue",
      "pages/expense-claims/ExpenseClaimWorkbenchPage.vue",
      "pages/spot-procurement/SpotProcurementWorkbenchPage.vue",
      "pages/general-procurement/GeneralProcurementWorkbenchPage.vue",
      "pages/fund-flow/FundFlowPage.vue"
    ];
    for (const ledgerPath of coreLedgers) {
      const source = fs.readFileSync(path.join(srcRoot, ledgerPath), "utf8");
      expect(source, `${ledgerPath} should enable scroll-mode="viewport"`).toContain('scroll-mode="viewport"');
      expect(source, `${ledgerPath} should not use legacy :header-affixed-top`).not.toContain(":header-affixed-top=");
      expect(source, `${ledgerPath} should bind :foot-data`).toContain(":foot-data=");
    }

    const fundFlow = fs.readFileSync(path.join(srcRoot, "pages/fund-flow/FundFlowPage.vue"), "utf8");
    expect(fundFlow).toContain("threshold: 60");
    expect(fundFlow).toContain("jg-money--inflow");
    expect(fundFlow).toContain("jg-money--outflow");
    expect(fundFlow).toContain("flow-summary-inline");
    expect(fundFlow).toContain("fundFlowPageFootData");
  });
});
