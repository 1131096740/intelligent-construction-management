import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  businessAmountFromLegacyCents,
  businessAmountToLegacyCents,
  businessAmountToPaymentCents,
  calculateBusinessLineAmount,
  calculateBusinessLineTaxAmounts,
  normalizeBusinessAmount,
  normalizeExpenseQuantity,
  paymentStatusForBusinessAmount,
  sumBusinessAmounts
} from "./business-decimal";
import { normalizeTaxRatePercent } from "./contract-tax-facts";

const SEED = 20261208;
const NUM_RUNS = 120;

const nonNegScaled4Arb = fc
  .bigInt({ min: 0n, max: 10n ** 12n })
  .map((units) => `${units / 10_000n}.${(units % 10_000n).toString().padStart(4, "0")}`);

const signedScaled4Arb = fc
  .bigInt({ min: -(10n ** 12n), max: 10n ** 12n })
  .map((units) => {
    const abs = units < 0n ? -units : units;
    return `${units < 0n ? "-" : ""}${abs / 10_000n}.${(abs % 10_000n).toString().padStart(4, "0")}`;
  });

const taxRateArb = fc
  .integer({ min: 0, max: 1_000_000 })
  .map((units) => `${Math.floor(units / 10_000)}.${String(units % 10_000).padStart(4, "0")}`);

function toScaled4(text: string): bigint {
  const neg = text.startsWith("-");
  const [i, f = ""] = (neg ? text.slice(1) : text).split(".");
  const val = BigInt(i) * 10_000n + BigInt(f.padEnd(4, "0"));
  return neg ? -val : val;
}

describe("F1 PBT: business-decimal & contract-tax-facts invariants", () => {
  it("normalizeBusinessAmount is idempotent and produces canonical 4-decimal strings", () => {
    fc.assert(
      fc.property(signedScaled4Arb, (raw) => {
        const once = normalizeBusinessAmount(raw, { allowNegative: true });
        expect(once).not.toBeNull();
        expect(once).toMatch(/^-?(?:0|[1-9]\d*)\.\d{4}$/u);
        expect(normalizeBusinessAmount(once, { allowNegative: true })).toBe(once);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("normalizeExpenseQuantity strips arbitrary leading zeros, stays strictly positive, and is idempotent", () => {
    const positiveQuantityArb = fc
      .tuple(
        fc.string({ unit: fc.constant("0"), minLength: 0, maxLength: 6 }),
        fc.bigInt({ min: 0n, max: 10n ** 12n }),
        fc.integer({ min: 0, max: 9999 }),
        fc.boolean()
      )
      .filter(([, intPart, fracPart]) => intPart > 0n || fracPart > 0);

    fc.assert(
      fc.property(positiveQuantityArb, ([leadingZeros, intPart, fracPart, includeDot]) => {
        const fracStr = includeDot ? `.${String(fracPart).padStart(4, "0")}` : "";
        const raw = `${leadingZeros}${intPart.toString()}${fracStr}`;
        if (intPart === 0n && (!includeDot || fracPart === 0)) return;
        const normalized = normalizeExpenseQuantity(raw);
        expect(normalized).not.toBeNull();
        expect(normalized).not.toMatch(/^0\d/u);
        expect(normalized).not.toMatch(/\.$/u);
        expect(normalized).not.toMatch(/\.\d*0$/u);
        expect(normalizeExpenseQuantity(normalized)).toBe(normalized);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("normalizeExpenseQuantity rejects >4 decimals, zero, or negative inputs", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant("0"),
          fc.constant("000.0000"),
          fc.integer({ min: 1, max: 999 }).map((n) => `-${n}`),
          fc.integer({ min: 1, max: 99999 }).map((n) => `1.${String(n).padStart(5, "0")}`)
        ),
        (bad) => {
          expect(() => normalizeExpenseQuantity(bad)).toThrow();
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("calculateBusinessLineTaxAmounts conserves net + tax === gross exactly for all quantities, prices, and rates", () => {
    fc.assert(
      fc.property(nonNegScaled4Arb, nonNegScaled4Arb, taxRateArb, (qty, price, rate) => {
        const res = calculateBusinessLineTaxAmounts(qty, price, rate);
        expect(res.taxInclusiveAmountYuan).toBe(calculateBusinessLineAmount(qty, price));
        expect(res.taxInclusiveAmountYuan).not.toBeNull();
        expect(res.taxExclusiveAmountYuan).not.toBeNull();
        expect(res.taxAmountYuan).not.toBeNull();
        const gross = toScaled4(res.taxInclusiveAmountYuan!);
        const net = toScaled4(res.taxExclusiveAmountYuan!);
        const tax = toScaled4(res.taxAmountYuan!);
        expect(net + tax).toBe(gross);
        expect(net).toBeGreaterThanOrEqual(0n);
        expect(tax).toBeGreaterThanOrEqual(0n);
        if (toScaled4(qty) === 0n) {
          expect(res.taxExclusiveUnitPrice).toBeNull();
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("sumBusinessAmounts is permutation-invariant and exact over signed BigInt scaled4 values", () => {
    fc.assert(
      fc.property(fc.array(signedScaled4Arb, { minLength: 0, maxLength: 25 }), (items) => {
        const expectedUnits = items.reduce((acc, s) => acc + toScaled4(s), 0n);
        const forward = sumBusinessAmounts(items)!;
        const reversed = sumBusinessAmounts([...items].reverse())!;
        expect(forward).toBe(reversed);
        expect(toScaled4(forward)).toBe(expectedUnits);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("businessAmountFromLegacyCents and businessAmountToLegacyCents round-trip signed 64-bit cents", () => {
    const int64CentsArb = fc.bigInt({
      min: -9_223_372_036_854_775_808n,
      max: 9_223_372_036_854_775_807n
    });
    fc.assert(
      fc.property(int64CentsArb, (cents) => {
        const yuan = businessAmountFromLegacyCents(cents);
        expect(yuan).not.toBeNull();
        expect(businessAmountToLegacyCents(yuan)).toBe(cents.toString());
        expect(businessAmountToPaymentCents(yuan)).toBe(cents.toString());
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("paymentStatusForBusinessAmount satisfies non-negative remaining and exact overpaid/paidInFull flags", () => {
    fc.assert(
      fc.property(
        nonNegScaled4Arb,
        fc.bigInt({ min: 0n, max: 10n ** 12n }),
        (amountYuan, paidCents) => {
          const status = paymentStatusForBusinessAmount(amountYuan, paidCents.toString())!;
          const limit = BigInt(status.limitCents);
          const remaining = BigInt(status.remainingCents);
          expect(remaining).toBeGreaterThanOrEqual(0n);
          expect(remaining).toBe(limit > paidCents ? limit - paidCents : 0n);
          expect(status.overpaid).toBe(paidCents > limit);
          expect(status.paidInFull).toBe(paidCents >= limit);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("normalizeTaxRatePercent is idempotent on [0, 100] with <= 6 decimals and rejects out-of-range values", () => {
    const validRateArb = fc.integer({ min: 0, max: 100_000_000 }).map((micro) => {
      const whole = Math.floor(micro / 1_000_000);
      const frac = String(micro % 1_000_000).padStart(6, "0");
      return `${whole}.${frac}`;
    });
    fc.assert(
      fc.property(validRateArb, fc.boolean(), (rate, withPercent) => {
        const input = withPercent ? `${rate}%` : rate;
        const normalized = normalizeTaxRatePercent(input);
        expect(normalizeTaxRatePercent(normalized)).toBe(normalized);
        expect(Number(normalized)).toBeGreaterThanOrEqual(0);
        expect(Number(normalized)).toBeLessThanOrEqual(100);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );

    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: 101, max: 500 }).map((n) => String(n)),
          fc.integer({ min: 1, max: 100 }).map((n) => `-${n}`),
          fc.constant("100.000001"),
          fc.constant("1.1234567")
        ),
        (bad) => {
          expect(() => normalizeTaxRatePercent(bad)).toThrow();
        }
      ),
      { seed: SEED, numRuns: 60 }
    );
  });
});
