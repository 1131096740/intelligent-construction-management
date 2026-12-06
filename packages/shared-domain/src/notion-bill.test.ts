import { describe, expect, it } from "vitest";
import {
  defaultNotionBillDocument,
  hasBillPrice,
  normalizeNotionBill,
  NOTION_BILL_MAX_SAFE_YUAN,
  priceNotionBill,
  readBillTaxRate,
  validateNotionBillInput
} from "./notion-bill";

describe("notion-bill domain validation", () => {
  it("enforces 0 <= taxRate <= 100 in readBillTaxRate", () => {
    expect(readBillTaxRate(0)).toBe(0);
    expect(readBillTaxRate("0%")).toBe(0);
    expect(readBillTaxRate(13)).toBe(13);
    expect(readBillTaxRate("100%")).toBe(100);
    expect(readBillTaxRate(-1)).toBeUndefined();
    expect(readBillTaxRate("100.01")).toBeUndefined();
    expect(readBillTaxRate(120)).toBeUndefined();
  });

  it("treats hasBillPrice as true only when amountInclTax is computed", () => {
    const onlyQty = priceNotionBill({
      ...defaultNotionBillDocument(),
      rows: [{ id: "r1", cells: { name: "钢筋", quantity: 10 } }]
    });
    expect(onlyQty.rows.some(hasBillPrice)).toBe(false);

    const onlyPrice = priceNotionBill({
      ...defaultNotionBillDocument(),
      rows: [{ id: "r2", cells: { name: "钢筋", unitPriceInclTax: 100 } }]
    });
    expect(onlyPrice.rows.some(hasBillPrice)).toBe(false);

    const complete = priceNotionBill({
      ...defaultNotionBillDocument(),
      rows: [{ id: "r3", cells: { name: "钢筋", quantity: 10, unitPriceInclTax: 100 } }]
    });
    expect(complete.rows.some(hasBillPrice)).toBe(true);
    expect(complete.totalAmountInclTaxYuan).toBe(1000);
  });

  it("rejects negative quantity/price/amount, out-of-range taxRate, and overflow amounts", () => {
    expect(validateNotionBillInput({ rows: [{ id: "r1", cells: { taxRate: 120 } }] })).toContain("0% 到 100%");
    expect(validateNotionBillInput({ rows: [{ id: "r1", cells: { taxRate: -3 } }] })).toContain("0% 到 100%");
    expect(validateNotionBillInput({ rows: [{ id: "r1", cells: { quantity: -2, unitPriceInclTax: 10 } }] })).toContain("不能为负数");
    expect(validateNotionBillInput({ rows: [{ id: "r1", cells: { quantity: 2, unitPriceInclTax: -10 } }] })).toContain("不能为负数");
    expect(validateNotionBillInput({ rows: [{ id: "r1", amountManual: true, cells: { amountInclTax: -100 } }] })).toContain("不能为负数");
    expect(validateNotionBillInput({ rows: [{ id: "r1", cells: { quantity: NOTION_BILL_MAX_SAFE_YUAN, unitPriceInclTax: 2 } }] })).toContain("安全上限");
    expect(validateNotionBillInput({ rows: [{ id: "r1", cells: { quantity: 2, unitPriceInclTax: 10, taxRate: 0 } }] })).toBeNull();

    const cleaned = normalizeNotionBill({
      rows: [{ id: "r1", cells: { name: "测试", quantity: -5, unitPriceInclTax: -10, taxRate: 150 } }]
    });
    expect(cleaned.rows[0].cells.quantity).toBeUndefined();
    expect(cleaned.rows[0].cells.unitPriceInclTax).toBeUndefined();
    expect(cleaned.rows[0].cells.taxRate).toBeUndefined();
    expect(cleaned.totalAmountInclTaxYuan).toBe(0);
  });
});
