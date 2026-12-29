import {
  canonicalize,
  fingerprint,
  formatAmountCents,
  isHistoricalExpenseTakeoverBatch,
  parseAmountCents,
  parseDateOnly,
  textValue
} from "./takeover-record.utils";

describe("takeover-record.utils", () => {
  it("parses exact non-negative yuan amounts into bigint cents and rejects invalid inputs", () => {
    expect(parseAmountCents("123.45")).toBe(12345n);
    expect(parseAmountCents("0")).toBe(0n);
    expect(parseAmountCents(10.5)).toBe(1050n);
    expect(() => parseAmountCents("-1")).toThrow();
    expect(() => parseAmountCents("1.234")).toThrow();
    expect(formatAmountCents(12305n)).toBe("123.05");
  });

  it("parses strict YYYY-MM-DD dates and canonicalizes object keys deterministically", () => {
    expect(parseDateOnly("2026-08-16").toISOString()).toBe("2026-08-16T00:00:00.000Z");
    expect(() => parseDateOnly("2026-02-30")).toThrow();
    expect(textValue("  abc  ")).toBe("abc");
    expect(textValue("   ")).toBeUndefined();
    expect(canonicalize({ b: 2n, a: 1 })).toEqual({ a: 1, b: "2" });
    expect(fingerprint({ b: 2, a: 1 })).toBe(fingerprint({ a: 1, b: 2 }));
  });

  it("identifies active project historical_expense batches separately from retired multi-scene batches", () => {
    expect(isHistoricalExpenseTakeoverBatch([{ sceneKey: "historical_expense" }], ["historical_expense"])).toBe(true);
    expect(isHistoricalExpenseTakeoverBatch([], ["historical_expense"])).toBe(true);
    expect(isHistoricalExpenseTakeoverBatch([{ sceneKey: "owner_settlement" }], ["owner_settlement"])).toBe(false);
    expect(isHistoricalExpenseTakeoverBatch([], ["owner_settlement"])).toBe(false);
    expect(isHistoricalExpenseTakeoverBatch([], [])).toBe(false);
  });
});
