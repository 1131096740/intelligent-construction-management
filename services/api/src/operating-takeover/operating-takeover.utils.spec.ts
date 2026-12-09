import {
  fingerprint,
  isHistoricalPostEffectiveOwnPayment,
  normalizeTakeoverRow,
  parseAmountCents
} from "./operating-takeover.utils";

describe("operating takeover pure rules", () => {
  it("defaults omitted evidenceLevel to A and rejects C-grade gap rows", () => {
    const baseValues = {
      businessRef: "历史-001",
      occurredAt: "2026-08-01",
      amountYuan: "100.05",
      counterpartyName: "供应商甲",
      sourceDescription: "原始付款凭据"
    };

    expect(normalizeTakeoverRow("historical_expense", baseValues).evidenceLevel).toBe("A");
    expect(
      normalizeTakeoverRow("historical_expense", { ...baseValues, evidenceLevel: "B" }).evidenceLevel
    ).toBe("B");
    expect(() =>
      normalizeTakeoverRow("historical_expense", { ...baseValues, evidenceLevel: "C" })
    ).toThrow("老项目期初补录不再支持缺口暂存，请凑齐业务凭证后再正式录入");
  });

  it("parses yuan without floating point money drift", () => {
    expect(parseAmountCents("100.05")).toBe(10005n);
    expect(parseAmountCents("8")).toBe(800n);
    expect(parseAmountCents(100.05)).toBe(10005n);
    expect(() => parseAmountCents(1.001)).toThrow();
    expect(() => parseAmountCents("1.001")).toThrow();
    expect(() => parseAmountCents("92233720368547758.08")).toThrow("金额超出系统可保存范围");
  });

  it("blocks own payments after the operating-ledger effective date", () => {
    const effectiveDate = new Date("2026-08-16T00:00:00.000Z");
    expect(isHistoricalPostEffectiveOwnPayment(
      "historical_expense",
      new Date("2026-08-17T00:00:00.000Z"),
      effectiveDate,
      { actualPayerName: "我方公司" }
    )).toBe(true);
    expect(isHistoricalPostEffectiveOwnPayment(
      "construction_enterprise_company_payment",
      new Date("2026-08-17T00:00:00.000Z"),
      effectiveDate,
      { actualPayerName: "施工企业" }
    )).toBe(false);
    expect(isHistoricalPostEffectiveOwnPayment(
      "employee_advance",
      new Date("2026-08-17T00:00:00.000Z"),
      effectiveDate,
      {}
    )).toBe(true);
  });

  it("keeps fingerprints stable when object key order changes", () => {
    expect(fingerprint({ b: 2, a: 1 })).toBe(fingerprint({ a: 1, b: 2 }));
  });
});
