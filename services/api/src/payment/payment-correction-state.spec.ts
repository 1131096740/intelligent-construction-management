import { correctionDateColumn, resolveCorrectionState } from "./payment-correction.service";
import { chinaDateOnly, requiredPastChinaDate } from "@jiangkong/shared-domain";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const start = { amountCents: 100n, paidAt: day("2026-11-01") };
const edge = (from: bigint, to: bigint, fromDay = "2026-11-01", toDay = fromDay) => ({
  originalAmountCents: from, correctedAmountCents: to, amountDeltaCents: to - from,
  originalPaidAt: day(fromDay), correctedPaidAt: day(toDay), confirmedAt: new Date("2026-11-04T00:00:00.000Z")
});

describe("payment correction current state", () => {
  it("distinguishes the China calendar date from the UTC date of the parsed instant", () => {
    const value = requiredPastChinaDate("2026-11-02", "付款日期", day("2026-11-28"));
    expect(value.toISOString()).toBe("2026-11-01T16:00:00.000Z");
    expect(chinaDateOnly(value)).toBe("2026-11-02");
  });

  it("stores the China calendar day at UTC midnight on both sides of the UTC and China boundaries", () => {
    expect(correctionDateColumn(new Date("2026-11-01T15:59:59.999Z")).toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(correctionDateColumn(new Date("2026-11-01T16:00:00.000Z")).toISOString()).toBe("2026-11-02T00:00:00.000Z");
    expect(correctionDateColumn(new Date("2026-11-02T00:00:00.000Z")).toISOString()).toBe("2026-11-02T00:00:00.000Z");
  });

  it("resolves continuous confirmations with identical timestamps", () => {
    expect(resolveCorrectionState(start, [edge(60n, 80n), edge(100n, 60n)]).amountCents).toBe(80n);
  });

  it("accepts interchangeable cycles and resolves their common end", () => {
    const rows = [edge(100n, 60n), edge(60n, 100n), edge(100n, 80n), edge(80n, 100n), edge(100n, 60n)];
    expect(resolveCorrectionState(start, rows).amountCents).toBe(60n);
  });

  it("rejects disconnected or broken chains", () => {
    expect(() => resolveCorrectionState(start, [edge(100n, 60n), edge(80n, 90n)])).toThrow("历史实付更正");
    expect(() => resolveCorrectionState(start, [edge(100n, 60n), edge(100n, 80n)])).toThrow("历史实付更正");
  });

  it("treats a date-only correction as a distinct state", () => {
    expect(resolveCorrectionState(start, [edge(100n, 100n, "2026-11-01", "2026-11-02")]))
      .toEqual({ amountCents: 100n, paidAt: day("2026-11-02") });
  });
});
