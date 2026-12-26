import { describe, expect, it } from "vitest";
import {
  defaultNotionBillDocument,
  formatNotionBillCell,
  formatNotionBillMoney,
  hasBillPrice,
  normalizeNotionBill,
  NOTION_BILL_MAX_SAFE_YUAN,
  notionBillHeaderKey,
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

  it("avoids binary floating-point rounding drift in row pricing and totals", () => {
    // 1.005 * 100 === 100.49999999999999 in IEEE-754 float, must round half-up to 1.01
    const bill = priceNotionBill({
      ...defaultNotionBillDocument(),
      rows: [
        { id: "r1", cells: { name: "项一", quantity: 1, unitPriceInclTax: 1.005, taxRate: 0 } },
        { id: "r2", cells: { name: "项二", quantity: 3, unitPriceInclTax: 19.99, taxRate: 13 } },
        { id: "r3", cells: { name: "项三", quantity: 1, unitPriceInclTax: 0.1, taxRate: 0 } },
        { id: "r4", cells: { name: "项四", quantity: 1, unitPriceInclTax: 0.2, taxRate: 0 } }
      ]
    });
    expect(bill.rows[0].cells.amountInclTax).toBe(1.01);
    expect(bill.rows[1].cells.amountInclTax).toBe(59.97);
    expect(bill.rows[1].cells.amountExclTax).toBe(53.07);
    expect(bill.rows[1].cells.taxAmount).toBe(6.9);
    expect(bill.totalAmountInclTaxYuan).toBe(61.28);
  });

  it("uses full-width Chinese parentheses for default bill headers while parsing both full-width and legacy half-width headers", () => {
    const doc = defaultNotionBillDocument();
    expect(doc.columns.map((column) => column.name)).toEqual([
      "名称",
      "规格型号",
      "单位",
      "数量",
      "税率（%）",
      "不含税单价（元）",
      "含税单价（元）",
      "不含税合价（元）",
      "税金（元）",
      "含税合价（元）",
      "备注"
    ]);
    for (const column of doc.columns) {
      expect(notionBillHeaderKey(column.name)).toBe(column.systemKey);
    }
    expect(notionBillHeaderKey("税率(%)")).toBe("taxRate");
    expect(notionBillHeaderKey("不含税单价(元)")).toBe("unitPriceExclTax");
    expect(notionBillHeaderKey("含税单价(元)")).toBe("unitPriceInclTax");
    expect(notionBillHeaderKey("不含税合价(元)")).toBe("amountExclTax");
    expect(notionBillHeaderKey("税金(元)")).toBe("taxAmount");
    expect(notionBillHeaderKey("含税合价(元)")).toBe("amountInclTax");
  });

  it("formats bill amounts and unit prices via pure BigInt decimal scaling without locale drift", () => {
    expect(formatNotionBillMoney(0)).toBe("0.00");
    expect(formatNotionBillMoney(-0)).toBe("0.00");
    expect(formatNotionBillMoney(-0.001)).toBe("0.00");
    expect(formatNotionBillMoney(1.005)).toBe("1.01");
    expect(formatNotionBillMoney(1234567.89)).toBe("1,234,567.89");
    expect(formatNotionBillMoney(-12345.675)).toBe("-12,345.68");
    expect(formatNotionBillMoney(NOTION_BILL_MAX_SAFE_YUAN)).toBe("90,000,000,000,000.00");
    expect(formatNotionBillMoney(Number.NaN)).toBe("");

    const doc = defaultNotionBillDocument();
    const byKey = (key: string) => doc.columns.find((column) => column.systemKey === key)!;
    expect(formatNotionBillCell(byKey("unitPriceInclTax"), 1234.5)).toBe("1,234.50");
    expect(formatNotionBillCell(byKey("unitPriceInclTax"), 1234.567)).toBe("1,234.567");
    expect(formatNotionBillCell(byKey("unitPriceInclTax"), 1234.5678)).toBe("1,234.5678");
    expect(formatNotionBillCell(byKey("unitPriceExclTax"), 1.00005)).toBe("1.0001");
    expect(formatNotionBillCell(byKey("unitPriceExclTax"), 0.1 + 0.2)).toBe("0.30");
    expect(formatNotionBillCell(byKey("amountInclTax"), 10050.06)).toBe("10,050.06");
    expect(formatNotionBillCell(byKey("taxRate"), 13)).toBe("13%");
  });
});
