import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  assertRefundNotBeforePaymentChinaDate,
  chinaDateOnly,
  chinaDateTimeInput,
  requiredPastChinaDate
} from "./business-date";

const SEED = 20261208;
const NUM_RUNS = 150;

const validTimestampMsArb = fc.integer({
  min: Date.UTC(2000, 0, 1, 0, 0, 0),
  max: Date.UTC(2035, 11, 31, 23, 59, 59)
});

describe("F11 PBT: Beijing calendar business-date invariants", () => {
  it("chinaDateOnly matches UTC+8 calendar projection for arbitrary timestamps and round-trips date strings", () => {
    fc.assert(
      fc.property(validTimestampMsArb, (ms) => {
        const instant = new Date(ms);
        const expectedBeijing = new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
        const computed = chinaDateOnly(instant);
        expect(computed).toBe(expectedBeijing);
        expect(chinaDateOnly(computed)).toBe(computed);

        const dtInput = chinaDateTimeInput(instant);
        expect(dtInput.slice(0, 10)).toBe(expectedBeijing);
        expect(chinaDateOnly(dtInput)).toBe(expectedBeijing);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("rejects impossible calendar dates across non-leap years and out-of-range months/days", () => {
    const nonLeapFeb29Arb = fc
      .integer({ min: 1900, max: 2100 })
      .filter((y) => !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)))
      .map((y) => `${String(y).padStart(4, "0")}-02-29`);

    const impossibleDateArb = fc.oneof(
      nonLeapFeb29Arb,
      fc.constant("0000-01-01"),
      fc.constant("2026-02-30"),
      fc.constant("2026-04-31"),
      fc.constant("2026-13-01"),
      fc.constant("2026-00-10"),
      fc.constant("2026-06-00"),
      fc.constant("2026-06-32")
    );

    fc.assert(
      fc.property(impossibleDateArb, (badDate) => {
        expect(() => chinaDateOnly(badDate)).toThrow();
        expect(() => requiredPastChinaDate(badDate, "业务日期", new Date("2030-01-01T00:00:00Z"))).toThrow();
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("assertRefundNotBeforePaymentChinaDate accepts iff Beijing date(refund) >= Beijing date(paid)", () => {
    fc.assert(
      fc.property(validTimestampMsArb, validTimestampMsArb, (paidMs, refundMs) => {
        const paid = new Date(paidMs);
        const refund = new Date(refundMs);
        if (chinaDateOnly(refund) < chinaDateOnly(paid)) {
          expect(() => assertRefundNotBeforePaymentChinaDate(refund, paid)).toThrow();
        } else {
          expect(() => assertRefundNotBeforePaymentChinaDate(refund, paid)).not.toThrow();
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("requiredPastChinaDate accepts timestamps <= now and rejects timestamps > now", () => {
    fc.assert(
      fc.property(validTimestampMsArb, fc.integer({ min: -86_400_000, max: 86_400_000 }), (nowMs, deltaMs) => {
        const now = new Date(nowMs);
        const target = new Date(nowMs + deltaMs);
        const iso = target.toISOString();
        if (deltaMs > 0) {
          expect(() => requiredPastChinaDate(iso, "收款日期", now)).toThrow();
        } else {
          const parsed = requiredPastChinaDate(iso, "收款日期", now);
          expect(parsed.getTime()).toBe(target.getTime());
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
